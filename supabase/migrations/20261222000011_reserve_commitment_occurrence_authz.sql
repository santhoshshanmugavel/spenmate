-- Migration 20261222000011: close the anonymous authorization bypass in
-- reserve_commitment_occurrence(uuid, uuid, bigint).
--
-- VULNERABILITY (confirmed on production catalog, read-only):
--   * The guard was `if p_user_id <> auth.uid() then raise ...`. For an
--     anonymous (or service_role) caller auth.uid() is NULL, so the comparison
--     is NULL, not true, and the guard never raised.
--   * The later ownership check compared the occurrence owner to the CALLER
--     SUPPLIED p_user_id, so a caller who supplied the victim's user id and
--     occurrence id passed every check and could change the victim's
--     planned_commitment_occurrences.reserved_minor.
--   * Production granted EXECUTE to PUBLIC, anon, authenticated and
--     service_role (this migration's 20261122000007 only ever granted
--     `authenticated`; nothing revoked the default grants).
--   * Existence oracle: an authenticated user got a different error for
--     "another user's occurrence" vs "no such occurrence".
--
-- WHY authenticated-only, no service_role path:
--   The only callers are the web server actions (cash-flow/commitments and
--   cash-flow/upcoming) through reserveForOccurrence(ctx, ...) with the user's
--   SESSION client. No service-role caller, MCP tool, cron job, trigger or other
--   SQL function calls it (verified in repo and in production; the two functions
--   that mention it, add_goal_contribution and auto_protect_occurrence_atomic,
--   only do so in comments). Trusting p_user_id when auth.uid() is NULL would
--   recreate this bug, so no bypass is added. If a trusted server caller is ever
--   needed, add a separate service_role-only function that derives identity
--   server-side instead of loosening this one.
--
-- WHAT CHANGES: identity checks, ownership scoping of every statement, pinned
-- search_path, grants. The reservation arithmetic, advisory lock, currency
-- check and balance guard are identical to 20261122000007 (production's body is
-- a comment-stripped copy of the same logic).
--
-- NOT CHANGED (pre-existing, tracked separately): when the user has no
-- smart_save_pools row, `select ... into v_smart_save_confirmed` sets it to NULL,
-- so the balance guard below evaluates to NULL and is skipped. Fixing it alters
-- reservation behaviour for users without a pool, so it needs its own decision.
--
-- Rollback (re-opens the hole; avoid): re-apply the function from
-- 20261122000007_reserve_commitment_fix.sql, then
--   grant execute on function public.reserve_commitment_occurrence(uuid, uuid, bigint) to anon, service_role;
-- Caution: default privileges in this database grant EXECUTE on NEW public
-- functions to anon/authenticated/service_role, so DROP FUNCTION + CREATE
-- FUNCTION would re-expose it. CREATE OR REPLACE keeps the grants below.
-- Re-run supabase/tests/reserve_commitment_occurrence_authz.sql after any change.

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
  v_new_reserved := least(v_current_reserved + p_additional_minor, v_amount_minor);

  -- No reserve account: CC commitment — allow reserve write without balance check.
  if v_reserve_account_id is null then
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
  end if;

  -- Account-level advisory lock — same primitive as Smart Save and CC RPCs.
  perform pg_advisory_xact_lock(hashtext(v_reserve_account_id::text));

  -- Re-read reserved_minor under the lock to prevent clobbering
  -- auto_protect_occurrence_atomic writes between the first read and the lock.
  select pco.reserved_minor
    into v_current_reserved
    from public.planned_commitment_occurrences pco
   where pco.id = p_occurrence_id
     and pco.user_id = v_uid
     for update;

  v_new_reserved := least(v_current_reserved + p_additional_minor, v_amount_minor);

  select a.balance_minor, a.currency into v_account_balance, v_account_currency
    from public.accounts a
   where a.id = v_reserve_account_id
     and a.user_id = v_uid
     and a.deleted_at is null;

  if found then
    -- Reject cross-currency reservations.
    if v_commitment_currency <> v_account_currency then
      raise exception 'commitment currency (%) does not match reserve account currency (%)',
        v_commitment_currency, v_account_currency
        using errcode = 'P0003';
    end if;

    -- Smart Save confirmed for this account's currency pool.
    select coalesce(sp.total_captured_minor - sp.total_released_minor - sp.total_reversed_minor, 0)
      into v_smart_save_confirmed
      from public.smart_save_pools sp
     where sp.user_id = v_uid and sp.currency = v_account_currency;

    -- Sum of all commitment reservations for this account.
    select coalesce(sum(pco2.reserved_minor), 0)
      into v_total_commitment
      from public.planned_commitment_occurrences pco2
      join public.planned_commitments pc2 on pc2.id = pco2.commitment_id
     where pco2.user_id = v_uid
       and pco2.status = 'upcoming'
       and pc2.reserve_account_id = v_reserve_account_id
       and pc2.deleted_at is null;

    -- (total - current + new) + smart_save_confirmed <= balance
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

-- Grants: authenticated only. No PUBLIC, anon or service_role path.
revoke all on function public.reserve_commitment_occurrence(uuid, uuid, bigint)
  from public, anon, authenticated, service_role;
grant execute on function public.reserve_commitment_occurrence(uuid, uuid, bigint)
  to authenticated;
