-- A trigger record has the shape of its own table. Do not reference
-- transactions.refund_of_item_id while invoked for transaction_items.
create or replace function public.validate_itemized_transaction()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_transaction_id uuid;
  v_txn public.transactions;
  v_item_count bigint;
  v_item_total bigint;
  v_item public.transaction_items;
  v_refunds bigint;
begin
  if tg_table_name = 'transactions' then
    if tg_op = 'DELETE' then v_transaction_id := old.id;
    else v_transaction_id := new.id; end if;
  else
    if tg_op = 'DELETE' then v_transaction_id := old.transaction_id;
    else v_transaction_id := new.transaction_id; end if;
  end if;

  select * into v_txn from public.transactions where id = v_transaction_id;
  if not found or v_txn.deleted_at is not null then return null; end if;

  select count(*), coalesce(sum(amount_minor), 0) into v_item_count, v_item_total
  from public.transaction_items where transaction_id = v_transaction_id and deleted_at is null;
  if v_txn.is_itemized then
    if v_txn.type <> 'expense' or v_txn.category_id is not null
       or v_item_count = 0 or v_item_total <> v_txn.amount_minor then
      raise exception 'item_total_mismatch';
    end if;
  elsif v_txn.type = 'expense' then
    if v_item_count <> 0 or v_txn.category_id is null then
      raise exception 'itemization_state_mismatch';
    end if;
  elsif v_item_count <> 0 then
    raise exception 'items_require_expense';
  end if;

  if tg_table_name = 'transactions' then
    if tg_op <> 'DELETE' then
      if new.refund_of_item_id is not null and new.deleted_at is null then
        select * into v_item from public.transaction_items
        where id = new.refund_of_item_id and user_id = new.user_id and deleted_at is null;
        if not found or new.type <> 'income' or new.category_id <> v_item.category_id then
          raise exception 'invalid_item_refund';
        end if;
        select coalesce(sum(amount_minor), 0) into v_refunds from public.transactions
        where refund_of_item_id = v_item.id and user_id = new.user_id
          and type = 'income' and deleted_at is null;
        if v_refunds > v_item.amount_minor then raise exception 'refund_exceeds_item_amount'; end if;
      end if;
    end if;
  else
    for v_item in select * from public.transaction_items
      where transaction_id = v_transaction_id and deleted_at is null
    loop
      select coalesce(sum(amount_minor), 0) into v_refunds from public.transactions
      where refund_of_item_id = v_item.id and user_id = v_item.user_id
        and type = 'income' and deleted_at is null;
      if v_refunds > v_item.amount_minor then raise exception 'refund_exceeds_item_amount'; end if;
    end loop;
  end if;
  return null;
end;
$$;
