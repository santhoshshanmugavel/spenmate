-- Phase 7C.1: Replace the unconditional unique index on (obligation_id, transaction_id)
-- with a partial index that only covers active (non-reversed) links.
--
-- The old unconditional index prevented re-applying the same payment transaction to
-- the same obligation after a reversal (error 23505), making the payment-correction
-- flow impossible. The partial index allows reversed links to coexist with a later
-- active link for the same (obligation, transaction) pair.
--
-- Safety: abort if any duplicate active allocations already exist in production.
-- Such rows would violate the new partial index and must be reconciled manually first.
do $$
declare
  v_dups int;
begin
  select count(*) into v_dups
  from (
    select obligation_id, transaction_id
    from public.credit_card_payment_links
    where reversed_at is null
    group by obligation_id, transaction_id
    having count(*) > 1
  ) x;
  if v_dups > 0 then
    raise exception
      'duplicate_active_allocations: % (obligation, transaction) pairs with multiple active links — '
      'run reconcilePaymentAllocations and resolve manually before applying this migration', v_dups;
  end if;
end; $$;

drop index if exists public.credit_card_payment_links_obligation_transaction;

create unique index credit_card_payment_links_obligation_transaction
  on public.credit_card_payment_links(obligation_id, transaction_id)
  where reversed_at is null;
