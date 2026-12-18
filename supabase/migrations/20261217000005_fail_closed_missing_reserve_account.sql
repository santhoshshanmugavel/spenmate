-- Fail closed when the reserve account cannot be resolved.
--
-- reserve_commitment_occurrence nested the currency and balance checks inside
-- `if found then`. A reserve-account lookup that returned no row (cross-user
-- reference, soft-deleted account) therefore skipped the balance guard and the
-- reservation was still written.
--
-- This adds an explicit rejection immediately after the lookup, using the
-- existing P0007 code and a stable machine-testable message. The legitimate
-- null-reserve credit-card path returns before the lookup and is unchanged;
-- archived accounts are still found; currency mismatches still raise P0003.
--
-- No grants, ownership, search_path or locking change. Rollback: re-apply
-- 20261217000004 (restores the skip) -- requires authorization.

CREATE OR REPLACE FUNCTION public.reserve_commitment_occurrence(p_user_id uuid, p_occurrence_id uuid, p_additional_minor bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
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
  v_commitment_currency  char(3);  -- Part 1A: commitment's own currency
  v_new_reserved         bigint;
begin
  -- Auth: fail closed on a NULL identity (for example anon/service_role)
  -- and require exact ownership.
  if auth.uid() is null or p_user_id is distinct from auth.uid() then
    raise exception 'not_authorized' using errcode = 'P0000';
  end if;

  if p_additional_minor < 0 then
    raise exception 'p_additional_minor must be non-negative' using errcode = 'P0001';
  end if;

  -- Read occurrence + parent commitment in one go (no lock yet).
  -- Part 1A: also read pc.currency for the currency match check below.
  select pco.id, pco.user_id, pco.commitment_id, pco.amount_minor, pco.reserved_minor,
         pc.reserve_account_id, pc.currency
    into v_occurrence_id, v_occ_user_id, v_commitment_id,
         v_amount_minor, v_current_reserved, v_reserve_account_id, v_commitment_currency
    from public.planned_commitment_occurrences pco
    join public.planned_commitments pc on pc.id = pco.commitment_id
   where pco.id = p_occurrence_id
     and pco.status = 'upcoming'
     and pc.deleted_at is null;

  if not found then
    raise exception 'occurrence not found or not in upcoming state' using errcode = 'P0002';
  end if;

  if v_occ_user_id <> p_user_id then
    raise exception 'not_authorized' using errcode = 'P0000';
  end if;

  -- Compute clamped value from pre-lock read (used by CC path only).
  v_new_reserved := least(v_current_reserved + p_additional_minor, v_amount_minor);

  -- No reserve account: CC commitment — allow reserve write without balance check.
  if v_reserve_account_id is null then
    update public.planned_commitment_occurrences
       set reserved_minor = v_new_reserved
     where id = p_occurrence_id;
    return jsonb_build_object(
      'occurrence_id', p_occurrence_id,
      'reserved_minor', v_new_reserved,
      'prev_minor', v_current_reserved,
      'clamped', (v_current_reserved + p_additional_minor > v_amount_minor)
    );
  end if;

  -- Acquire account-level advisory lock — same primitive as Smart Save and CC RPCs.
  perform pg_advisory_xact_lock(hashtext(v_reserve_account_id::text));

  -- Part 1B: Re-read reserved_minor under the lock to prevent clobbering
  -- auto_protect_occurrence_atomic writes that occurred between our initial read
  -- and the advisory lock acquisition.
  select pco.reserved_minor
    into v_current_reserved
    from public.planned_commitment_occurrences pco
   where pco.id = p_occurrence_id
     for update;

  -- Recompute v_new_reserved with the fresh (locked) reserved_minor.
  v_new_reserved := least(v_current_reserved + p_additional_minor, v_amount_minor);

  -- Read account balance and currency.
  select a.balance_minor, a.currency into v_account_balance, v_account_currency
    from public.accounts a
   where a.id = v_reserve_account_id
     and a.user_id = p_user_id
     and a.deleted_at is null;

  -- Fail closed: an unresolved reserve account must never mean "skip the
  -- balance guard". The lookup filters ownership and soft deletion, so this
  -- covers cross-user references, deleted accounts and any other miss. The
  -- legitimate credit-card path (reserve_account_id IS NULL) returned earlier.
  if not found then
    raise exception 'reserve account unavailable' using errcode = 'P0007';
  end if;

  if found then
    -- Part 1A: Reject cross-currency reservations. A commitment denominated in
    -- one currency must not reserve against an account in another. A missing
    -- account is rejected before this block (fail closed), so the account is
    -- always present here.
    if v_commitment_currency <> v_account_currency then
      raise exception 'commitment currency (%) does not match reserve account currency (%)',
        v_commitment_currency, v_account_currency
        using errcode = 'P0003';
    end if;

    -- Smart Save confirmed for this account's currency pool. A missing pool
    -- row means ZERO confirmed Smart Save: SUM over zero rows is NULL, so
    -- without the COALESCE the balance guard below evaluates to NULL and is
    -- silently skipped. smart_save_pools is unique per (user_id, currency),
    -- so SUM is equivalent to the single-row arithmetic.
    select coalesce(sum(sp.total_captured_minor - sp.total_released_minor - sp.total_reversed_minor), 0)
      into v_smart_save_confirmed
      from public.smart_save_pools sp
     where sp.user_id = p_user_id and sp.currency = v_account_currency;

    -- Sum of all commitment reservations for this account (including this occurrence's
    -- CURRENT locked value; we adjust by the net change below).
    select coalesce(sum(pco2.reserved_minor), 0)
      into v_total_commitment
      from public.planned_commitment_occurrences pco2
      join public.planned_commitments pc2 on pc2.id = pco2.commitment_id
     where pco2.user_id = p_user_id
       and pco2.status = 'upcoming'
       and pc2.reserve_account_id = v_reserve_account_id
       and pc2.deleted_at is null;

    -- Effective total after this change:
    --   (total_commitment - current_occ_reserved + new_reserved) + smart_save_confirmed <= balance
    if (v_total_commitment - v_current_reserved + v_new_reserved) + v_smart_save_confirmed > v_account_balance then
      raise exception 'commitment reservation would exceed available balance after existing reservations'
        using errcode = 'P0007';
    end if;
  end if;

  -- Write.
  update public.planned_commitment_occurrences
     set reserved_minor = v_new_reserved
   where id = p_occurrence_id;

  return jsonb_build_object(
    'occurrence_id', p_occurrence_id,
    'reserved_minor', v_new_reserved,
    'prev_minor', v_current_reserved,
    'clamped', (v_current_reserved + p_additional_minor > v_amount_minor)
  );
end;
$function$;

revoke execute on function public.reserve_commitment_occurrence(uuid, uuid, bigint) from public, anon, service_role;
grant execute on function public.reserve_commitment_occurrence(uuid, uuid, bigint) to authenticated;
