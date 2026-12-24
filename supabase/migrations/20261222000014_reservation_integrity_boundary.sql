-- Reservation integrity boundary: ONE database-enforced guard for every writer of
-- planned_commitment_occurrences.reserved_minor.
--
-- Prompt 5 closed the reserve RPC. Writers inventory (Prompt 6) found these other
-- paths that raise a reservation with NO affordability check:
--   * createPlannedCommitment  (owner client INSERT with reserved_minor set)
--   * confirm_command createCommitment / reserveOccurrence (SECURITY DEFINER)
--   * auto_protect_occurrence_atomic (service_role cron)
--   * a direct owner PATCH of reserved_minor (RLS only checks user_id)
--   * re-pointing a commitment to a different reserve account (or un-deleting it)
-- confirm_command cannot be safely re-issued here (32 KB, production history has
-- drifted), so the invariant is enforced where every writer must pass: the table.
--
-- Design
--   A. BEFORE INSERT/UPDATE row trigger on planned_commitment_occurrences
--      (occurrence_reservation_2_guard): whenever the counted reservation
--      (reserved_minor of an 'upcoming' row) grows, or an upcoming reservation is
--      moved to another commitment, it
--        1. requires READ COMMITTED (see "Isolation"),
--        2. takes the per-user reservation lock pg_advisory_xact_lock(hashtext(
--           'reservation:' || user_id)), THEN reads the commitment and its reserve
--           account (fresh snapshot: sees any re-point that committed first),
--        3. rejects a missing / deleted / foreign account (P0008) or a currency
--           mismatch (P0003),
--        4. rejects (P0007) when  other upcoming reservations on the account
--           + this row + confirmed Smart Save pool  >  account balance.
--      Decreases, no-ops and status-only changes return immediately: no lock, no
--      read. Card-bill commitments (no reserve account) are unchanged: no guard.
--   B. BEFORE UPDATE trigger on planned_commitments
--      (commitment_reserve_account_guard): re-pointing the reserve account, or
--      un-deleting a commitment, re-validates that commitment's upcoming
--      reservations against the NEW account under the same per-user key, so an
--      in-flight reserve (even one on a card-bill commitment with no account yet)
--      is waited for and counted.
--   C. reserve_commitment_occurrence becomes the thin, authorized API: auth, status
--      and clamp under the occurrence row lock; the guard is the trigger above (one
--      source of truth, no duplicated arithmetic).
--   D. auto_protect_occurrence_atomic: guarded by the trigger; an unaffordable
--      target is reported as skipped (reason not_affordable) instead of reserving.
--      Pinned search_path; ACL unchanged (service_role only).
--   E. unprotect_commitment_occurrence (new): authorized, row-locked, atomic
--      decrease with an audit_log row. Replaces client read-modify-write.
--
-- Lock model
--   Order, always: (1) row locks (accounts, planned_commitments, occurrences) taken by the
--   statement itself, INCLUDING the parent rows its foreign-key checks will lock (the guard
--   takes those explicitly, as KEY SHARE, before step 2: an FK check runs after a BEFORE
--   trigger); (2) ONE dedicated per-user advisory key, the two-int form
--   pg_advisory_xact_lock(hashtext('reservation'), hashtext(user_id::text)), taken last;
--   (3) plain reads only. The two-int form lives in a different pg_locks key space
--   (objsubid 2) from the single-bigint hashtext(account_id) / hashtext(txn_id) locks used
--   by goal, refund, Smart Save, credit-card and payment functions, so a hash collision with
--   those cannot create a cycle; same-user collisions only serialise. The shared account
--   key was rejected earlier: with it the guard (occurrence row -> account key) formed
--   deadlock cycles with functions that take the account key first and then rows
--   (pay_commitment_occurrence_atomic).
--   The account row is deliberately NOT locked by the occurrence guard: that would add
--   occurrence-row -> account-row against pay's account-row -> occurrence-row.
--   Claim and its limits: for every sanctioned single-row writer (reserve, unprotect,
--   auto_protect, confirm_command, create, re-point, pay, skip) no cycle includes the key;
--   this is established by the P-series tests and review, not proven. A multi-row API
--   statement (several occurrences in one UPDATE) holds the key while it locks its next row
--   and can therefore deadlock with a concurrent reserve (PostgreSQL aborts one side with
--   40P01, atomically); the application never issues such statements.
--   Serialization with Smart Save captures is intentionally not kept: capture_smart_save
--   ignores reservations (one-sided, out of scope), so every interleaving of capture and
--   reserve ends in a state reachable under a shared lock as well.
--   Granularity is per user (the pool is per user and currency; single-tenant app,
--   one user's reservations are low-rate).
--
-- Concurrent debits (account balance)
--   create_transaction does not consult reservations: spending reserved money is
--   allowed. A debit that commits between the guard's balance read and the
--   reservation commit therefore has a valid serial order (reserve, then debit).
--   The invariant is "no reservation is CREATED beyond the balance"; it is not "the
--   balance can never fall below reservations". Covered by a two-session test.
--
-- Isolation
--   The guard's soundness needs each statement to take a fresh snapshot after the
--   advisory wait, i.e. READ COMMITTED (the PostgreSQL default and the only mode
--   PostgREST / supabase-js / the Vercel server use). REPEATABLE READ and
--   SERIALIZABLE snapshots are fixed at the first statement, so the guard would
--   read stale totals. Instead of silently under-protecting, a reservation increase
--   in any other isolation level fails with 0A000.
--
-- Not covered here (documented exceptions)
--   * Writers that disable triggers (session_replication_role = replica; superuser
--     maintenance, legacy fixtures) bypass the guard by design.
--   * capture_smart_save checks pool + contribution <= balance but not commitment
--     reservations (the opposite direction); Smart Save is out of scope.
--   * Over-reservations that already exist are not touched; they only block NEW
--     increases on that account until the balance covers them.
--
-- Rollout: migration 20261222000016 (blocks direct API-role writes of
-- reserved_minor) must be applied AFTER the web deploy that switched to the RPCs.
-- This file alone is backward compatible with the deployed app: it only rejects
-- over-balance writes (P0007) and keeps direct writes within the balance working.
--
-- Rollback (order matters; dropping the triggers alone is NOT enough, the thin reserve RPC would
-- then have no balance check): (1) drop 16's trigger/function first if applied; (2) drop triggers
-- occurrence_reservation_2_guard and commitment_reserve_account_guard and functions
-- enforce_occurrence_reservation / enforce_commitment_reserve_account; (3) re-apply the body of
-- reserve_commitment_occurrence from 20261222000012 and of auto_protect_occurrence_atomic from
-- 20260919000005, then RE-PIN its search path:
--   alter function public.auto_protect_occurrence_atomic(uuid, uuid, uuid, bigint, bigint) set search_path = public, pg_temp;
-- (create or replace with the old body drops the setting); (4) drop unprotect_commitment_occurrence
-- (the web unprotect action calls it: roll the web back first). Existing reservations are untouched.
--
-- Idempotent: CREATE OR REPLACE / DROP TRIGGER IF EXISTS.

-- ── A. occurrence reservation guard ────────────────────────────────────────────
create or replace function public.enforce_occurrence_reservation()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_old_eff  bigint := 0;
  v_new_eff  bigint;
  v_acct     uuid;
  v_ccy      text;
  v_cuser    uuid;
  v_cdel     timestamptz;
  v_bal      bigint;
  v_acct_ccy text;
  v_pool     bigint;
  v_other    bigint;
begin
  v_new_eff := case when new.status = 'upcoming' then new.reserved_minor else 0 end;
  if tg_op = 'UPDATE' then
    v_old_eff := case when old.status = 'upcoming' then old.reserved_minor else 0 end;
  end if;

  -- Decreases, no-ops and rows that count for nothing cannot make anything
  -- unaffordable. (A reservation moved to another commitment is re-checked.)
  if v_new_eff = 0 then
    return new;
  end if;
  if tg_op = 'UPDATE'
     and v_new_eff <= v_old_eff
     and new.commitment_id is not distinct from old.commitment_id then
    return new;
  end if;

  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'reservation changes require READ COMMITTED isolation (transaction is %)',
      current_setting('transaction_isolation') using errcode = '0A000';
  end if;

  -- The reservation key is a dedicated, per-user leaf lock (see "Lock model"): taken BEFORE the
  -- commitment is read, so a concurrent re-point or reserve on the same user's commitments is
  -- either fully visible here (it committed first) or waits for us.
  -- Row locks that the foreign-key check would take anyway are taken BEFORE the key (an FK check runs after
  -- this BEFORE trigger, so otherwise the key would be held while it waits for the parent row).
  if tg_op = 'INSERT' or old.commitment_id is distinct from new.commitment_id then
    perform 1 from public.planned_commitments pc0 where pc0.id = new.commitment_id for key share;
  end if;
  -- Same reason for the matched transaction (third review, F1): its FK check also runs after this trigger,
  -- and update_transaction-like functions hold transactions rows FOR UPDATE.
  if new.matched_transaction_id is not null
     and (tg_op = 'INSERT' or old.matched_transaction_id is distinct from new.matched_transaction_id) then
    perform 1 from public.transactions t0 where t0.id = new.matched_transaction_id for key share;
  end if;
  perform pg_advisory_xact_lock(hashtext('reservation'), hashtext(new.user_id::text));

  -- Each statement below is a fresh READ COMMITTED snapshot, taken after the lock.
  select pc.reserve_account_id, pc.currency, pc.user_id, pc.deleted_at
    into v_acct, v_ccy, v_cuser, v_cdel
    from public.planned_commitments pc
   where pc.id = new.commitment_id;
  if not found or v_cuser is distinct from new.user_id or v_cdel is not null then
    raise exception 'occurrence not found or not in upcoming state' using errcode = 'P0002';
  end if;
  if v_acct is null then
    return new;                         -- card-bill commitment: no reserve account to protect
  end if;

  select a.balance_minor, a.currency into v_bal, v_acct_ccy
    from public.accounts a
   where a.id = v_acct and a.user_id = new.user_id and a.deleted_at is null;
  if not found then
    raise exception 'reserve account unavailable' using errcode = 'P0008';
  end if;
  if v_ccy is distinct from v_acct_ccy then
    raise exception 'commitment currency (%) does not match reserve account currency (%)',
      v_ccy, v_acct_ccy using errcode = 'P0003';
  end if;

  -- No pool row = nothing captured (a bare SELECT INTO would yield NULL and skip the check).
  select coalesce(
           (select sp.total_captured_minor - sp.total_released_minor - sp.total_reversed_minor
              from public.smart_save_pools sp
             where sp.user_id = new.user_id and sp.currency = v_acct_ccy),
           0)
    into v_pool;

  select coalesce(sum(o.reserved_minor), 0) into v_other
    from public.planned_commitment_occurrences o
    join public.planned_commitments c on c.id = o.commitment_id
   where o.user_id = new.user_id
     and o.status = 'upcoming'
     and o.id <> new.id
     and c.user_id = new.user_id
     and c.reserve_account_id = v_acct
     and c.deleted_at is null;

  if v_other + v_new_eff + v_pool > v_bal then
    raise exception 'commitment reservation would exceed available balance after existing reservations'
      using errcode = 'P0007';
  end if;
  return new;
end;
$$;
revoke all on function public.enforce_occurrence_reservation() from public, anon, authenticated, service_role;

drop trigger if exists occurrence_reservation_2_guard on public.planned_commitment_occurrences;
create trigger occurrence_reservation_2_guard
  before insert or update on public.planned_commitment_occurrences
  for each row execute function public.enforce_occurrence_reservation();

-- ── B. commitment re-point / un-delete guard ───────────────────────────────────
create or replace function public.enforce_commitment_reserve_account()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_mine     bigint;
  v_bal      bigint;
  v_acct_ccy text;
  v_pool     bigint;
  v_other    bigint;
begin
  if new.deleted_at is not null or new.reserve_account_id is null then
    return new;
  end if;
  if not (old.reserve_account_id is distinct from new.reserve_account_id
          or old.deleted_at is not null) then
    return new;
  end if;

  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'reservation changes require READ COMMITTED isolation (transaction is %)',
      current_setting('transaction_isolation') using errcode = '0A000';
  end if;

  -- Same single per-user key as the occurrence guard: waits for any in-flight reservation of this
  -- user's commitments (including card-bill ones that have no account yet) and counts it.
  -- Review finding B1 (independent, post-redesign): the FK check on the NEW reserve account runs after this
  -- BEFORE trigger and needs KEY SHARE on that account row, which create_transaction (so every payment)
  -- holds FOR UPDATE while it waits for an occurrence row that a reserve holds while it waits for this key:
  -- three-session cycle. So the account row lock is taken BEFORE the key, exactly when the FK check will
  -- run (an account reference changed); an un-delete with unchanged accounts takes no new row lock.
  -- A single UPDATE can change the reserve, payment and funding accounts together, and the FK checks on
  -- ALL of them run after this BEFORE trigger (second independent review, N1), so every changed account
  -- row is locked here, in id order, before the key.
  perform 1 from public.accounts a0
   where a0.id in (
     case when old.reserve_account_id is distinct from new.reserve_account_id then new.reserve_account_id end,
     case when old.payment_account_id is distinct from new.payment_account_id then new.payment_account_id end,
     case when old.funding_account_id is distinct from new.funding_account_id then new.funding_account_id end)
   order by a0.id
     for key share;
  perform pg_advisory_xact_lock(hashtext('reservation'), hashtext(new.user_id::text));

  select coalesce(sum(o.reserved_minor), 0) into v_mine
    from public.planned_commitment_occurrences o
   where o.commitment_id = new.id and o.user_id = new.user_id and o.status = 'upcoming';
  if v_mine = 0 then
    return new;                         -- nothing reserved: ownership is the FK's job
  end if;

  select a.balance_minor, a.currency into v_bal, v_acct_ccy
    from public.accounts a
   where a.id = new.reserve_account_id and a.user_id = new.user_id and a.deleted_at is null;
  if not found then
    raise exception 'reserve account unavailable' using errcode = 'P0008';
  end if;
  if new.currency is distinct from v_acct_ccy then
    raise exception 'commitment currency (%) does not match reserve account currency (%)',
      new.currency, v_acct_ccy using errcode = 'P0003';
  end if;

  select coalesce(
           (select sp.total_captured_minor - sp.total_released_minor - sp.total_reversed_minor
              from public.smart_save_pools sp
             where sp.user_id = new.user_id and sp.currency = v_acct_ccy),
           0)
    into v_pool;

  select coalesce(sum(o.reserved_minor), 0) into v_other
    from public.planned_commitment_occurrences o
    join public.planned_commitments c on c.id = o.commitment_id
   where o.user_id = new.user_id
     and o.status = 'upcoming'
     and c.user_id = new.user_id
     and c.reserve_account_id = new.reserve_account_id
     and c.deleted_at is null
     and c.id <> new.id;

  if v_other + v_mine + v_pool > v_bal then
    raise exception 'commitment reservation would exceed available balance after existing reservations'
      using errcode = 'P0007';
  end if;
  return new;
end;
$$;
revoke all on function public.enforce_commitment_reserve_account() from public, anon, authenticated, service_role;

drop trigger if exists commitment_reserve_account_guard on public.planned_commitments;
create trigger commitment_reserve_account_guard
  before update on public.planned_commitments
  for each row
  when (old.reserve_account_id is distinct from new.reserve_account_id
        or old.deleted_at is distinct from new.deleted_at)
  execute function public.enforce_commitment_reserve_account();

-- ── C. reserve_commitment_occurrence: thin authorized API ──────────────────────
-- Authorization (20261222000011) is unchanged: non-NULL auth.uid(), p_user_id must
-- match, user-scoped lookups, EXECUTE only to authenticated, pinned search_path.
-- The balance guard moved to the trigger; error codes are unchanged.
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
  v_uid              uuid := auth.uid();
  v_commitment_id    uuid;
  v_amount_minor     bigint;
  v_current_reserved bigint;
  v_cdeleted         timestamptz;
  v_new_reserved     bigint;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if p_user_id is null or p_user_id is distinct from v_uid then
    raise exception 'not_authorized' using errcode = 'P0000';
  end if;
  if p_additional_minor is null or p_additional_minor < 0 then
    raise exception 'p_additional_minor must be non-negative' using errcode = 'P0001';
  end if;

  -- Unlocked, caller-scoped lookup: another user's occurrence is "not found".
  select pco.commitment_id into v_commitment_id
    from public.planned_commitment_occurrences pco
    join public.planned_commitments pc on pc.id = pco.commitment_id
   where pco.id = p_occurrence_id and pco.user_id = v_uid and pc.user_id = v_uid
     and pco.status = 'upcoming' and pc.deleted_at is null;
  if not found then
    raise exception 'occurrence not found or not in upcoming state' using errcode = 'P0002';
  end if;

  -- Row lock first (the advisory lock is the trigger's, taken last). On a wait,
  -- READ COMMITTED re-checks status = 'upcoming' on the committed row version.
  select pco.amount_minor, pco.reserved_minor
    into v_amount_minor, v_current_reserved
    from public.planned_commitment_occurrences pco
   where pco.id = p_occurrence_id and pco.user_id = v_uid and pco.status = 'upcoming'
     for update;
  if not found then
    raise exception 'occurrence not found or not in upcoming state' using errcode = 'P0002';
  end if;

  -- Commitment read in its own statement: fresh snapshot, sees a soft-delete that
  -- committed while we waited for the row lock.
  select pc.deleted_at into v_cdeleted
    from public.planned_commitments pc where pc.id = v_commitment_id and pc.user_id = v_uid;
  if not found or v_cdeleted is not null then
    raise exception 'occurrence not found or not in upcoming state' using errcode = 'P0002';
  end if;

  v_new_reserved := least(v_current_reserved + p_additional_minor, v_amount_minor);

  update public.planned_commitment_occurrences
     set reserved_minor = v_new_reserved
   where id = p_occurrence_id and user_id = v_uid;     -- guard trigger runs here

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

-- ── D. auto_protect_occurrence_atomic ──────────────────────────────────────────
-- Behaviour kept: GREATEST() never decreases, status = 'upcoming' guard, audit row.
-- Changed: no explicit advisory lock (the guard trigger takes it last, after the row
-- lock the UPDATE needs); search_path pinned; an unaffordable target is reported as
-- skipped with reason 'not_affordable' (the cron already treats skipped as a no-op).
create or replace function public.auto_protect_occurrence_atomic(
  p_user_id            uuid,
  p_occurrence_id      uuid,
  p_commitment_id      uuid,
  p_new_reserved_minor bigint,
  p_previous_reserved  bigint
)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_final   bigint;
  v_updated int;
begin
  -- service_role (trusted cron) has no auth.uid(); EXECUTE is granted to it alone.
  if auth.uid() is not null and auth.uid() != p_user_id then
    raise exception 'Unauthorized';
  end if;

  begin
    update public.planned_commitment_occurrences
       set reserved_minor = greatest(reserved_minor, p_new_reserved_minor)
     where id            = p_occurrence_id
       and user_id       = p_user_id
       and commitment_id = p_commitment_id
       and status        = 'upcoming'
    returning reserved_minor into v_final;
    get diagnostics v_updated = row_count;
  exception
    when sqlstate 'P0007' or sqlstate 'P0008' or sqlstate 'P0003' then
      return json_build_object('reserved_minor', null, 'skipped', true, 'reason', 'not_affordable');
  end;

  if v_updated = 0 then
    return json_build_object('reserved_minor', null, 'skipped', true);
  end if;

  insert into public.audit_log (user_id, actor, action, entity_type, entity_id, before, after)
  values (p_user_id, 'system', 'auto_protect', 'commitment_occurrence', p_occurrence_id,
          jsonb_build_object('reserved_minor', p_previous_reserved),
          jsonb_build_object('reserved_minor', v_final));

  return json_build_object('reserved_minor', v_final, 'skipped', false);
end;
$$;
revoke all on function public.auto_protect_occurrence_atomic(uuid, uuid, uuid, bigint, bigint)
  from public, anon, authenticated;
grant execute on function public.auto_protect_occurrence_atomic(uuid, uuid, uuid, bigint, bigint)
  to service_role;

-- ── E. unprotect_commitment_occurrence ─────────────────────────────────────────
create or replace function public.unprotect_commitment_occurrence(
  p_user_id       uuid,
  p_occurrence_id uuid,
  p_amount_minor  bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid     uuid := auth.uid();
  v_current bigint;
  v_removed bigint;
  v_new     bigint;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if p_user_id is null or p_user_id is distinct from v_uid then
    raise exception 'not_authorized' using errcode = 'P0000';
  end if;
  if p_amount_minor is null or p_amount_minor <= 0 then
    raise exception 'p_amount_minor must be positive' using errcode = 'P0001';
  end if;

  select pco.reserved_minor into v_current
    from public.planned_commitment_occurrences pco
   where pco.id = p_occurrence_id and pco.user_id = v_uid and pco.status = 'upcoming'
     for update;
  if not found then
    raise exception 'occurrence not found or not in upcoming state' using errcode = 'P0002';
  end if;

  v_removed := least(p_amount_minor, v_current);
  v_new := v_current - v_removed;

  if v_removed > 0 then
    update public.planned_commitment_occurrences
       set reserved_minor = v_new
     where id = p_occurrence_id and user_id = v_uid;

    insert into public.audit_log (user_id, actor, action, entity_type, entity_id, before, after)
    values (v_uid, 'web', 'unprotect_occurrence', 'commitment_occurrence', p_occurrence_id,
            jsonb_build_object('reserved_minor', v_current),
            jsonb_build_object('reserved_minor', v_new));
  end if;

  return jsonb_build_object(
    'occurrence_id', p_occurrence_id,
    'reserved_minor', v_new,
    'prev_minor', v_current,
    'removed_minor', v_removed
  );
end;
$$;
revoke all on function public.unprotect_commitment_occurrence(uuid, uuid, bigint)
  from public, anon, authenticated, service_role;
grant execute on function public.unprotect_commitment_occurrence(uuid, uuid, bigint)
  to authenticated;
