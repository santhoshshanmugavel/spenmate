-- Payment reversal infrastructure.
--
-- Part A: Add reversed_at to credit_card_payment_links.
--   Reversal soft-deletes the link (sets reversed_at) instead of removing
--   the row, preserving audit history. The apply RPC already filters on
--   reversed_at IS NULL so reversed links are excluded from idempotency checks.
--
-- Part B: reverse_payment_allocation RPC.
--   Given a transaction_id, reverses ALL non-reversed payment links for that
--   transaction (a transaction may theoretically be applied to multiple
--   obligations, though typically it is one). For each link:
--     1. Locks the obligation row.
--     2. Marks the link reversed.
--     3. Decrements obligation.paid_minor by the reversed amount.
--     4. Recalculates and writes the obligation status.
--   Atomic per obligation. All obligations for the transaction are processed
--   in one function call.
--
-- Called by the TypeScript reversePaymentAllocation service after a transfer
-- transaction is deleted or reassigned.
--
-- Returns JSON array of reversed link records for the caller to log.

-- ── Part A ────────────────────────────────────────────────────────────────

alter table public.credit_card_payment_links
  add column if not exists reversed_at timestamptz;

-- Index for fast lookup of active (non-reversed) links per transaction
create index if not exists credit_card_payment_links_active_txn
  on public.credit_card_payment_links(transaction_id)
  where reversed_at is null;

-- ── Part B ────────────────────────────────────────────────────────────────

create or replace function reverse_payment_allocation(
  p_user_id        uuid,
  p_transaction_id uuid
) returns json
language plpgsql security definer
set search_path = public
as $$
declare
  v_link      record;
  v_obligation credit_card_payment_obligations;
  v_new_paid  bigint;
  v_new_remaining bigint;
  v_new_status text;
  v_reversed  json[] := '{}';
begin
  -- Auth check
  if p_user_id <> auth.uid() then
    raise exception 'not_authorized';
  end if;

  -- Process each non-reversed link for this transaction
  for v_link in
    select l.id as link_id,
           l.obligation_id,
           l.amount_applied_minor
      from credit_card_payment_links l
     where l.transaction_id = p_transaction_id
       and l.user_id        = p_user_id
       and l.reversed_at    is null
     order by l.created_at
  loop
    -- Lock the obligation row
    select * into v_obligation
      from credit_card_payment_obligations
     where id      = v_link.obligation_id
       and user_id = p_user_id
     for update;

    if not found then
      continue; -- obligation deleted; skip this link
    end if;

    -- Mark link reversed
    update credit_card_payment_links
       set reversed_at = now(),
           updated_at  = now()
     where id = v_link.link_id;

    -- Decrement paid_minor, floor at 0
    v_new_paid      := greatest(0, v_obligation.paid_minor - v_link.amount_applied_minor);
    v_new_remaining := greatest(0, v_obligation.statement_balance_minor - v_new_paid);
    v_new_status    := case
      when v_new_remaining = 0 and v_obligation.statement_balance_minor = 0 then 'paid'
      when v_new_paid = 0 then 'unpaid'
      else 'partial'
    end;

    update credit_card_payment_obligations
       set paid_minor  = v_new_paid,
           status      = v_new_status,
           updated_at  = now()
     where id = v_link.obligation_id;

    v_reversed := v_reversed || json_build_object(
      'link_id',              v_link.link_id,
      'obligation_id',        v_link.obligation_id,
      'amount_reversed_minor', v_link.amount_applied_minor,
      'new_obligation_status', v_new_status
    )::json;
  end loop;

  return json_build_object('reversed', to_json(v_reversed));
end;
$$;

grant execute on function reverse_payment_allocation(uuid, uuid)
  to authenticated;
