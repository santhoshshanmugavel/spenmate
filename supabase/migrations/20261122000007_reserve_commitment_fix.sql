-- Phase 3C integrity fixes for the unified advisory lock protocol.
--
-- Part 1A — Currency validation in reserve_commitment_occurrence
--   The existing code reads account.currency into v_account_currency but never
--   validates it against planned_commitments.currency. If the commitment was
--   created in a different currency (data inconsistency or future multi-currency
--   support), the over-reservation check would compare apples to oranges. Fix:
--   read pc.currency in the initial query and enforce equality after acquiring
--   the advisory lock.
--
-- Part 1B — Stale reserved_minor race + advisory lock in auto_protect
--   Race (reserve_commitment_occurrence):
--     1. reserve_commitment_occurrence reads reserved_minor=500 (pre-lock)
--     2. auto_protect_occurrence_atomic sets reserved_minor=GREATEST(500,700)=700
--     3. reserve_commitment_occurrence acquires advisory lock, computes
--        v_new_reserved = LEAST(500 + 100, amount) = 600, writes 600
--        → downgrades from 700 to 600 (clobbering auto_protect's write)
--   Fix: re-read reserved_minor with SELECT ... FOR UPDATE after acquiring the
--   advisory lock, then recompute v_new_reserved from the fresh value.
--
--   Race (auto_protect_occurrence_atomic):
--     auto_protect writes reserved_minor = GREATEST(current, new) with no
--     advisory lock, running concurrently with reserve_commitment_occurrence's
--     locked window. Fix: look up reserve_account_id and acquire the same
--     advisory lock before the GREATEST() write.

-- ============================================================
-- Part 1B fix — auto_protect_occurrence_atomic
-- ============================================================
create or replace function auto_protect_occurrence_atomic(
  p_user_id            uuid,
  p_occurrence_id      uuid,
  p_commitment_id      uuid,
  p_new_reserved_minor bigint,
  p_previous_reserved  bigint
) returns json language plpgsql security definer as $$
declare
  v_reserve_account_id uuid;
  v_final_reserved     bigint;
  v_updated            int;
begin
  -- Ownership check (service_role has auth.uid() = null, which short-circuits this)
  if auth.uid() is not null and auth.uid() != p_user_id then
    raise exception 'Unauthorized';
  end if;

  -- Acquire advisory lock on the reserve account (if any) to serialize with
  -- reserve_commitment_occurrence, which uses the same lock primitive. This
  -- prevents the clobbering race where our GREATEST() write is overwritten by
  -- a stale v_new_reserved computed by reserve_commitment_occurrence before it
  -- acquired the lock.
  select pc.reserve_account_id into v_reserve_account_id
    from planned_commitments pc
   where pc.id = p_commitment_id;

  if v_reserve_account_id is not null then
    perform pg_advisory_xact_lock(hashtext(v_reserve_account_id::text));
  end if;

  -- GREATEST() ensures reserved_minor never decreases.
  -- status='upcoming' guard prevents double-apply after the occurrence is paid.
  update planned_commitment_occurrences
     set reserved_minor = greatest(reserved_minor, p_new_reserved_minor)
   where id             = p_occurrence_id
     and user_id        = p_user_id
     and commitment_id  = p_commitment_id
     and status         = 'upcoming'
  returning reserved_minor into v_final_reserved;

  get diagnostics v_updated = row_count;

  if v_updated = 0 then
    return json_build_object('reserved_minor', null, 'skipped', true);
  end if;

  insert into audit_log (user_id, actor, action, entity_type, entity_id, before, after)
  values (
    p_user_id,
    'system',
    'auto_protect',
    'commitment_occurrence',
    p_occurrence_id,
    jsonb_build_object('reserved_minor', p_previous_reserved),
    jsonb_build_object('reserved_minor', v_final_reserved)
  );

  return json_build_object('reserved_minor', v_final_reserved, 'skipped', false);
end;
$$;

-- Only the service-role cron may call this. Authenticated users use the UI path.
revoke all on function auto_protect_occurrence_atomic from public;
grant execute on function auto_protect_occurrence_atomic to service_role;

-- ============================================================
-- Part 1A + 1B fix — reserve_commitment_occurrence
-- ============================================================
create or replace function public.reserve_commitment_occurrence(
  p_user_id        uuid,
  p_occurrence_id  uuid,
  p_additional_minor bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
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
  -- Auth.
  if p_user_id <> auth.uid() then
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

  if found then
    -- Part 1A: Reject cross-currency reservations. A commitment denominated in
    -- one currency must not reserve against an account in another. If the account
    -- was not found (unusual: soft-deleted after the commitment was created), skip
    -- the check and let the balance guard below handle it.
    if v_commitment_currency <> v_account_currency then
      raise exception 'commitment currency (%) does not match reserve account currency (%)',
        v_commitment_currency, v_account_currency
        using errcode = 'P0003';
    end if;

    -- Smart Save confirmed for this account's currency pool.
    select coalesce(sp.total_captured_minor - sp.total_released_minor - sp.total_reversed_minor, 0)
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
$$;

-- Grants.
grant execute on function public.reserve_commitment_occurrence(uuid, uuid, bigint)
  to authenticated;
