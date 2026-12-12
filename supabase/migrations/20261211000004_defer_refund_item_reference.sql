-- Account deletion removes the user's transactions in one statement. Purchases
-- cascade to their items while refund rows reference those items, so validate
-- the relationship at transaction end rather than blocking the cascade.
-- A surviving refund still cannot reference an item that was deleted.
alter table public.transactions
  drop constraint transactions_refund_item_owner_fk,
  add constraint transactions_refund_item_owner_fk
    foreign key (refund_of_item_id, user_id)
    references public.transaction_items(id, user_id)
    on delete no action deferrable initially deferred;
