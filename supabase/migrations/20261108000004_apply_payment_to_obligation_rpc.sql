-- Atomic credit card payment allocation RPC.
--
-- Replaces the TypeScript read-modify-write in applyPaymentToObligation with
-- a single SECURITY DEFINER function that holds a row lock for the duration
-- of the transaction. This eliminates:
--   (a) The crash window between INSERT credit_card_payment_links and
--       UPDATE credit_card_payment_obligations.paid_minor.
--   (b) The concurrency race where two payments read a stale paid_minor
--       and both write paid_minor = 0 + their_amount instead of the correct sum.
--
-- Called by packages/domain/application/src/services/creditCardPayment.ts
-- via ctx.supabase.rpc('apply_payment_to_obligation', {...}).
--
-- Returns a JSON object:
--   { outcome, obligation_id, link_id, amount_applied_minor, new_status,
--     remaining_minor, reason }
-- outcome values mirror PaymentMatchResult: 'matched' | 'already_paid' |
-- 'unmatched'.
--
-- IDEMPOTENT: re-running with the same (p_obligation_id, p_transaction_id)
-- after a previous 'matched' call returns 'already_paid' (the unique index
-- on credit_card_payment_links prevents a second INSERT; the SELECT detects
-- the existing link).

create or replace function apply_payment_to_obligation(
  p_user_id        uuid,
  p_obligation_id  uuid,
  p_transaction_id uuid
) returns json
language plpgsql security definer
set search_path = public
as $$
declare
  v_obligation  credit_card_payment_obligations;
  v_txn         transactions;
  v_link_id     uuid;
  v_existing_link_id uuid;
  v_amount      bigint;
  v_new_paid    bigint;
  v_new_remaining bigint;
  v_new_status  text;
begin
  -- Auth check: caller must be the owner
  if p_user_id <> auth.uid() then
    raise exception 'not_authorized';
  end if;

  -- Lock the obligation row to serialize concurrent payments
  select * into v_obligation
    from credit_card_payment_obligations
   where id = p_obligation_id
     and user_id = p_user_id
   for update;

  if not found then
    return json_build_object('outcome', 'unmatched', 'reason', 'Obligation not found.');
  end if;

  if v_obligation.status = 'paid' then
    return json_build_object(
      'outcome', 'already_paid',
      'obligation_id', p_obligation_id,
      'remaining_minor', 0
    );
  end if;

  -- Validate the transaction
  select * into v_txn
    from transactions
   where id = p_transaction_id
     and user_id = p_user_id
     and account_id = v_obligation.account_id
     and type = 'transfer'
     and deleted_at is null;

  if not found then
    return json_build_object(
      'outcome', 'unmatched',
      'reason', 'Transaction not found or does not match obligation account.'
    );
  end if;

  -- Idempotency: check for an existing non-reversed link
  select id into v_existing_link_id
    from credit_card_payment_links
   where obligation_id = p_obligation_id
     and transaction_id = p_transaction_id
     and reversed_at is null
   limit 1;

  if found then
    return json_build_object(
      'outcome', 'already_paid',
      'obligation_id', p_obligation_id,
      'reason', 'Transaction already applied to this obligation.'
    );
  end if;

  -- Calculate amount: capped at remaining balance (re-read from locked row)
  v_amount := least(
    v_txn.amount_minor,
    greatest(0, v_obligation.statement_balance_minor - v_obligation.paid_minor)
  );

  if v_amount <= 0 then
    return json_build_object(
      'outcome', 'already_paid',
      'obligation_id', p_obligation_id,
      'remaining_minor', 0
    );
  end if;

  -- Insert payment link
  insert into credit_card_payment_links
    (user_id, obligation_id, transaction_id, amount_applied_minor)
  values
    (p_user_id, p_obligation_id, p_transaction_id, v_amount)
  returning id into v_link_id;

  -- Atomically update paid_minor using the locked row's value
  v_new_paid      := v_obligation.paid_minor + v_amount;
  v_new_remaining := greatest(0, v_obligation.statement_balance_minor - v_new_paid);
  v_new_status    := case
    when v_new_remaining = 0 then 'paid'
    else 'partial'
  end;

  update credit_card_payment_obligations
     set paid_minor  = v_new_paid,
         status      = v_new_status,
         updated_at  = now()
   where id = p_obligation_id;

  return json_build_object(
    'outcome',               'matched',
    'obligation_id',         p_obligation_id,
    'link_id',               v_link_id,
    'amount_applied_minor',  v_amount,
    'new_status',            v_new_status,
    'remaining_minor',       v_new_remaining
  );
end;
$$;

-- Grant to authenticated so PostgREST / Supabase client can call it
grant execute on function apply_payment_to_obligation(uuid, uuid, uuid)
  to authenticated;
