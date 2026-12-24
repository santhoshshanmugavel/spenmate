-- Reserve-commitment financial-integrity hardening (builds on 20261222000011).
--
-- Fixes three confirmed defects in public.reserve_commitment_occurrence. The
-- authorization model of 20261222000011 is unchanged and re-asserted below.
--
-- 1. Missing Smart Save pool bypassed the balance guard.
--    `select coalesce(a - b - c, 0) into v from smart_save_pools where ...` returns
--    ZERO rows for a user with no pool, so v became NULL, the guard compared
--    NULL > balance, and the over-reservation check was skipped. Pools are created
--    lazily by the first capture_smart_save, so most users have none. A missing
--    pool now means 0 captured, the same reading smartSaveRepo already uses
--    ("Returns 0 when no pool exists"). BEHAVIOUR CHANGE: reservations that exceed
--    the account balance are now rejected (P0007) for users without a pool.
--    Same class: a reserve account that is missing, deleted or not owned by the
--    caller no longer skips the guard; it is rejected with P0008.
--
-- 2. Status race. The status filter was applied only in an UNLOCKED read; the later
--    SELECT ... FOR UPDATE had none, so a pay/skip that committed in between still
--    received a reservation (verified with two real sessions, see
--    supabase/tests/reserve_commitment_occurrence_concurrency.sh C1). The locked
--    read now re-applies status = 'upcoming' (and ownership, and the commitment's
--    soft-delete flag) and re-reads amount/reserved/currency under the lock.
--
-- 3. Card-bill lost update. The no-reserve-account path took no lock and wrote a
--    value computed from the stale unlocked read, so two concurrent calls
--    overwrote each other (C3: 100000 instead of 200000). Both paths now go
--    through the same locked read. No new lock object is introduced: the
--    occurrence row lock is the authoritative serialization point; the existing
--    per-account advisory lock is kept for the cross-occurrence balance guard.
--
-- Lock order (unchanged, now uniform): advisory(reserve account) -> occurrence row.
-- auto_protect_occurrence_atomic uses the same order; pay_commitment_occurrence_atomic,
-- skip and mark-paid take only the occurrence row (never the advisory lock), so
-- there is no lock cycle. Stress-tested in concurrency test C6.
--
-- If the commitment is soft-deleted, or its reserve account is changed, while a call
-- waits for the account lock or the row lock, the call fails (P0002 / 40001,
-- retryable) instead of guarding the wrong account.
--
-- Not a database invariant (honest scope): this closes the reserve RPC. Other paths
-- still write reserved_minor without the balance guard and are NOT changed here:
-- createPlannedCommitment inserts the first occurrence with reserved_minor set;
-- auto_protect_occurrence_atomic (service_role cron) has no balance guard;
-- updateOccurrenceReserve / unprotect do a client-side read-modify-write; RLS lets
-- the owner PATCH reserved_minor directly; re-pointing a commitment's reserve
-- account is unguarded. REPEATABLE READ / SERIALIZABLE clients can also bypass the
-- cross-occurrence guard (the advisory-lock wait does not refresh their snapshot);
-- default READ COMMITTED (PostgREST) is unaffected. Users whose accounts are
-- already over-reserved (possible through the old no-pool bypass) are now refused
-- further reservations on that account (P0007) until the balance covers them.
--
-- Not changed: reservation arithmetic, clamping to the occurrence amount,
-- currency check, advisory-lock key, return shape, grants (authenticated only),
-- search_path (public, pg_temp), authorization checks.
--
-- Rollback: re-apply the function body from 20261222000011 (keeps authorization,
-- restores the three defects). Do NOT roll back to 20261122000007: it re-opens the
-- authorization bypass.
--
-- Idempotent: CREATE OR REPLACE preserves ACLs; the revoke/grant below re-asserts them.

create or replace function public.reserve_commitment_occurrence(
  p_user_id          uuid,
  p_occurrence_id    uuid,
  p_additional_minor bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid                  uuid := auth.uid();
  v_occurrence_id        uuid;
  v_commitment_id        uuid;
  v_amount_minor         bigint;
  v_current_reserved     bigint;
  v_occ_user_id          uuid;
  v_reserve_account_id   uuid;
  v_account_balance      bigint;
  v_smart_save_confirmed bigint := 0;
  v_total_commitment     bigint := 0;
  v_account_currency     char(3);
  v_commitment_currency  char(3);
  v_new_reserved         bigint;
  v_locked_account_id    uuid;
  v_commitment_deleted   timestamptz;
begin
  -- Auth: require an authenticated identity and bind p_user_id to it.
  -- NULL-safe: a missing auth.uid() or p_user_id is rejected, never "passes".
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if p_user_id is null or p_user_id is distinct from v_uid then
    raise exception 'not_authorized' using errcode = 'P0000';
  end if;

  if p_additional_minor is null or p_additional_minor < 0 then
    raise exception 'p_additional_minor must be non-negative' using errcode = 'P0001';
  end if;

  -- Read occurrence + parent commitment, constrained to the caller's own rows so
  -- another user's occurrence is indistinguishable from "not found".
  select pco.id, pco.user_id, pco.commitment_id, pco.amount_minor, pco.reserved_minor,
         pc.reserve_account_id, pc.currency
    into v_occurrence_id, v_occ_user_id, v_commitment_id,
         v_amount_minor, v_current_reserved, v_reserve_account_id, v_commitment_currency
    from public.planned_commitment_occurrences pco
    join public.planned_commitments pc on pc.id = pco.commitment_id
   where pco.id = p_occurrence_id
     and pco.user_id = v_uid
     and pc.user_id = v_uid
     and pco.status = 'upcoming'
     and pc.deleted_at is null;

  if not found then
    raise exception 'occurrence not found or not in upcoming state' using errcode = 'P0002';
  end if;

  -- Defense in depth (the query above already scopes to v_uid).
  if v_occ_user_id is distinct from v_uid then
    raise exception 'not_authorized' using errcode = 'P0000';
  end if;

  -- Compute clamped value from pre-lock read (used by CC path only).
  -- Lock order: reserve-account advisory lock first, then the occurrence row.
  -- auto_protect_occurrence_atomic uses the same order; pay/skip only lock the
  -- row, so no cycle is possible. Card-bill occurrences (no reserve account)
  -- have no account to serialize on and go straight to the row lock.
  if v_reserve_account_id is not null then
    perform pg_advisory_xact_lock(hashtext(v_reserve_account_id::text));
  end if;

  -- Authoritative read of the OCCURRENCE under its row lock. Status and amounts
  -- above came from an unlocked read and may be stale. In READ COMMITTED, when this
  -- statement had to wait for a concurrent pay/skip/reserve, Postgres re-checks the
  -- WHERE clause (including status = 'upcoming') against the committed row version,
  -- so an occurrence that stopped being eligible is simply not found.
  select pco.amount_minor, pco.reserved_minor
    into v_amount_minor, v_current_reserved
    from public.planned_commitment_occurrences pco
   where pco.id = p_occurrence_id
     and pco.user_id = v_uid
     and pco.status = 'upcoming'
     for update;

  if not found then
    raise exception 'occurrence not found or not in upcoming state' using errcode = 'P0002';
  end if;

  -- The COMMITMENT is deliberately read in a separate statement: it is not locked,
  -- and a join inside the statement above would keep the commitment version from
  -- the snapshot taken BEFORE the row-lock wait (only the locked table is
  -- re-checked). A new statement gets a fresh READ COMMITTED snapshot, so this sees
  -- a soft-delete or reserve-account change committed while we waited. A change
  -- committed after this statement is not prevented (no lock on the commitment);
  -- see "Not a database invariant" above.
  select pc.reserve_account_id, pc.currency, pc.deleted_at
    into v_locked_account_id, v_commitment_currency, v_commitment_deleted
    from public.planned_commitments pc
   where pc.id = v_commitment_id
     and pc.user_id = v_uid;

  if not found or v_commitment_deleted is not null then
    raise exception 'occurrence not found or not in upcoming state' using errcode = 'P0002';
  end if;

  -- The commitment was re-pointed at another reserve account while we waited:
  -- we hold the wrong account's lock. Fail closed; the caller can retry.
  if v_locked_account_id is distinct from v_reserve_account_id then
    raise exception 'commitment changed concurrently, retry' using errcode = '40001';
  end if;

  v_new_reserved := least(v_current_reserved + p_additional_minor, v_amount_minor);

  if v_reserve_account_id is not null then
    select a.balance_minor, a.currency into v_account_balance, v_account_currency
      from public.accounts a
     where a.id = v_reserve_account_id
       and a.user_id = v_uid
       and a.deleted_at is null;

    -- A reservation that cannot be proven affordable is rejected. Previously a
    -- missing/foreign/deleted account silently skipped the guard.
    if not found then
      raise exception 'reserve account unavailable' using errcode = 'P0008';
    end if;

    if v_commitment_currency <> v_account_currency then
      raise exception 'commitment currency (%) does not match reserve account currency (%)',
        v_commitment_currency, v_account_currency
        using errcode = 'P0003';
    end if;

    -- No smart_save_pools row means nothing has been captured: zero, exactly as
    -- smartSaveRepo reads it. (A bare SELECT INTO yields NULL, which made the
    -- comparison below NULL and skipped the guard.)
    select coalesce(
             (select sp.total_captured_minor - sp.total_released_minor - sp.total_reversed_minor
                from public.smart_save_pools sp
               where sp.user_id = v_uid and sp.currency = v_account_currency),
             0)
      into v_smart_save_confirmed;

    select coalesce(sum(pco2.reserved_minor), 0)
      into v_total_commitment
      from public.planned_commitment_occurrences pco2
      join public.planned_commitments pc2 on pc2.id = pco2.commitment_id
     where pco2.user_id = v_uid
       and pco2.status = 'upcoming'
       and pc2.reserve_account_id = v_reserve_account_id
       and pc2.deleted_at is null;

    if (v_total_commitment - v_current_reserved + v_new_reserved) + v_smart_save_confirmed > v_account_balance then
      raise exception 'commitment reservation would exceed available balance after existing reservations'
        using errcode = 'P0007';
    end if;
  end if;

  update public.planned_commitment_occurrences
     set reserved_minor = v_new_reserved
   where id = p_occurrence_id
     and user_id = v_uid;

  return jsonb_build_object(
    'occurrence_id', p_occurrence_id,
    'reserved_minor', v_new_reserved,
    'prev_minor', v_current_reserved,
    'clamped', (v_current_reserved + p_additional_minor > v_amount_minor)
  );
end;
$$;
revoke all on function public.reserve_commitment_occurrence(uuid, uuid, bigint)
  from public, anon, authenticated, service_role;
grant execute on function public.reserve_commitment_occurrence(uuid, uuid, bigint)
  to authenticated;
