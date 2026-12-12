-- Optional product-level detail for one expense transaction.
-- This is not the disabled splitTransaction feature: one parent remains the
-- sole ledger/account movement; children only allocate its category spend.

create unique index transactions_id_user_id_key on public.transactions (id, user_id);

create table public.transaction_items (
  id uuid primary key default gen_random_uuid(),
  transaction_id uuid not null,
  user_id uuid not null references auth.users(id),
  item_name text not null check (char_length(btrim(item_name)) between 1 and 200),
  brand text check (brand is null or char_length(btrim(brand)) <= 120),
  amount_minor bigint not null check (amount_minor > 0),
  category_id uuid not null references public.categories(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint transaction_items_parent_owner_fk
    foreign key (transaction_id, user_id)
    references public.transactions(id, user_id) on delete cascade,
  constraint transaction_items_id_owner_key unique (id, user_id)
);

create index transaction_items_parent_idx
  on public.transaction_items (user_id, transaction_id)
  where deleted_at is null;
create index transaction_items_category_parent_idx
  on public.transaction_items (user_id, category_id, transaction_id)
  where deleted_at is null;

alter table public.transactions
  add column is_itemized boolean not null default false,
  add column refund_of_item_id uuid,
  add constraint transactions_refund_income_only
    check (refund_of_item_id is null or type = 'income'),
  add constraint transactions_refund_item_owner_fk
    foreign key (refund_of_item_id, user_id)
    references public.transaction_items(id, user_id) on delete restrict;

-- Income still always needs a category. An itemized expense has no single
-- legacy category; a deferred constraint trigger below verifies its items.
alter table public.transactions
  drop constraint transactions_category_required_for_income_expense,
  add constraint transactions_category_required_for_income
    check (type <> 'income' or category_id is not null);

-- Itemized and refund rows must go through their atomic SECURITY DEFINER
-- functions so account effects and audit entries cannot be bypassed by a
-- direct PostgREST INSERT/UPDATE under the otherwise user-scoped policies.
drop policy "insert own transactions" on public.transactions;
create policy "insert own transactions" on public.transactions for insert
  with check (
    user_id = auth.uid()
    and not is_itemized
    and refund_of_item_id is null
    and (plan_id is null or exists (
      select 1 from public.financial_plans p where p.id = plan_id and p.user_id = auth.uid()
    ))
    and (plan_item_id is null or exists (
      select 1 from public.financial_plan_items pi where pi.id = plan_item_id and pi.user_id = auth.uid()
    ))
  );

drop policy "update own transactions" on public.transactions;
create policy "update own transactions" on public.transactions for update
  using (user_id = auth.uid())
  with check (
    user_id = auth.uid()
    and not is_itemized
    and refund_of_item_id is null
    and (plan_id is null or exists (
      select 1 from public.financial_plans p where p.id = plan_id and p.user_id = auth.uid()
    ))
    and (plan_item_id is null or exists (
      select 1 from public.financial_plan_items pi where pi.id = plan_item_id and pi.user_id = auth.uid()
    ))
  );

alter table public.transaction_items enable row level security;

create policy "select own transaction items"
  on public.transaction_items for select to authenticated
  using (user_id = auth.uid());

-- No direct INSERT/UPDATE/DELETE policy is granted on transaction_items.
-- The SECURITY DEFINER transaction RPCs are the only write path, ensuring
-- the parent amount, account delta, child rows, and audit entry stay atomic.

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
    if tg_op = 'DELETE' then
      v_transaction_id := old.id;
    else
      v_transaction_id := new.id;
    end if;
  else
    if tg_op = 'DELETE' then
      v_transaction_id := old.transaction_id;
    else
      v_transaction_id := new.transaction_id;
    end if;
  end if;

  select * into v_txn
  from public.transactions
  where id = v_transaction_id;
  if not found or v_txn.deleted_at is not null then
    return null;
  end if;

  select count(*), coalesce(sum(amount_minor), 0)
  into v_item_count, v_item_total
  from public.transaction_items
  where transaction_id = v_transaction_id and deleted_at is null;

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

  -- A saved refund is tied to the original item/category. It may not exceed
  -- the item's price, including across concurrent refund requests.
  if tg_table_name = 'transactions' and tg_op <> 'DELETE'
     and new.refund_of_item_id is not null and new.deleted_at is null then
    select * into v_item
    from public.transaction_items
    where id = new.refund_of_item_id and user_id = new.user_id
      and deleted_at is null;
    if not found or new.type <> 'income' or new.category_id <> v_item.category_id then
      raise exception 'invalid_item_refund';
    end if;
    select coalesce(sum(amount_minor), 0) into v_refunds
    from public.transactions
    where refund_of_item_id = v_item.id and user_id = new.user_id
      and type = 'income' and deleted_at is null;
    if v_refunds > v_item.amount_minor then
      raise exception 'refund_exceeds_item_amount';
    end if;
  end if;

  if tg_table_name = 'transaction_items' then
    for v_item in
      select * from public.transaction_items
      where transaction_id = v_transaction_id and deleted_at is null
    loop
      select coalesce(sum(amount_minor), 0) into v_refunds
      from public.transactions
      where refund_of_item_id = v_item.id and user_id = v_item.user_id
        and type = 'income' and deleted_at is null;
      if v_refunds > v_item.amount_minor then
        raise exception 'refund_exceeds_item_amount';
      end if;
    end loop;
  end if;
  return null;
end;
$$;

create constraint trigger transactions_itemized_consistency
  after insert or update on public.transactions
  deferrable initially deferred
  for each row execute function public.validate_itemized_transaction();

create constraint trigger transaction_items_parent_consistency
  after insert or update or delete on public.transaction_items
  deferrable initially deferred
  for each row execute function public.validate_itemized_transaction();

create or replace function public.create_itemized_transaction(
  p_user_id uuid,
  p_account_id uuid,
  p_amount_minor bigint,
  p_merchant text,
  p_item_name text,
  p_description text,
  p_occurred_at timestamptz,
  p_items jsonb,
  p_actor audit_actor default 'web'
)
returns public.transactions
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_account public.accounts;
  v_txn public.transactions;
  v_item jsonb;
  v_category_id uuid;
  v_item_name text;
  v_brand text;
  v_item_amount bigint;
  v_total bigint := 0;
  v_count integer;
begin
  if auth.uid() is not null and p_user_id <> auth.uid() then
    raise exception 'not_authorized';
  end if;
  if p_amount_minor <= 0 or p_amount_minor > 1000000000000 then
    raise exception 'invalid_amount';
  end if;
  if jsonb_typeof(p_items) <> 'array' then raise exception 'invalid_items'; end if;
  v_count := jsonb_array_length(p_items);
  if v_count < 1 or v_count > 50 then raise exception 'invalid_items'; end if;

  select * into v_account from public.accounts
  where id = p_account_id and user_id = p_user_id
    and type in ('bank', 'cash', 'credit_card') and is_archived = false
  for update;
  if not found then raise exception 'account_not_eligible'; end if;

  insert into public.transactions (
    user_id, account_id, type, amount_minor, currency, category_id,
    item_name, merchant, description, occurred_at, is_itemized
  ) values (
    p_user_id, p_account_id, 'expense', p_amount_minor, v_account.currency,
    null, p_item_name, p_merchant, p_description, p_occurred_at, true
  ) returning * into v_txn;

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    v_item_name := nullif(btrim(v_item->>'name'), '');
    v_brand := nullif(btrim(v_item->>'brand'), '');
    v_category_id := nullif(v_item->>'categoryId', '')::uuid;
    v_item_amount := nullif(v_item->>'amountMinor', '')::bigint;
    if v_item_name is null or char_length(v_item_name) > 200
       or (v_brand is not null and char_length(v_brand) > 120)
       or v_category_id is null or v_item_amount is null or v_item_amount <= 0 then
      raise exception 'invalid_items';
    end if;
    perform 1 from public.categories
      where id = v_category_id and (user_id is null or user_id = p_user_id)
        and archived_at is null;
    if not found then raise exception 'category_not_found'; end if;
    insert into public.transaction_items (
      transaction_id, user_id, item_name, brand, amount_minor, category_id
    ) values (
      v_txn.id, p_user_id, v_item_name, v_brand, v_item_amount, v_category_id
    );
    v_total := v_total + v_item_amount;
  end loop;
  if v_total <> p_amount_minor then raise exception 'item_total_mismatch'; end if;

  if v_account.type = 'credit_card' then
    update public.accounts set credit_used_minor = coalesce(credit_used_minor, 0) + p_amount_minor,
      updated_at = now() where id = p_account_id;
  else
    update public.accounts set balance_minor = balance_minor - p_amount_minor,
      updated_at = now() where id = p_account_id;
  end if;
  insert into public.audit_log (user_id, actor, action, entity_type, entity_id, before, after)
  values (p_user_id, p_actor, 'create_itemized_transaction', 'transaction', v_txn.id,
    null, jsonb_build_object('amount_minor', p_amount_minor, 'item_count', v_count, 'account_id', p_account_id));
  return v_txn;
end;
$$;

create or replace function public.update_itemized_transaction(
  p_user_id uuid,
  p_transaction_id uuid,
  p_account_id uuid,
  p_amount_minor bigint,
  p_merchant text,
  p_item_name text,
  p_description text,
  p_occurred_at timestamptz,
  p_items jsonb,
  p_actor audit_actor default 'web'
)
returns public.transactions
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_old public.transactions;
  v_old_account public.accounts;
  v_new_account public.accounts;
  v_updated public.transactions;
  v_item jsonb;
  v_old_item public.transaction_items;
  v_item_id uuid;
  v_item_name text;
  v_brand text;
  v_category_id uuid;
  v_item_amount bigint;
  v_total bigint := 0;
  v_item_ids uuid[] := array[]::uuid[];
  v_refund_total bigint;
  v_count integer;
begin
  if auth.uid() is not null and p_user_id <> auth.uid() then raise exception 'not_authorized'; end if;
  select * into v_old from public.transactions
  where id = p_transaction_id and user_id = p_user_id and deleted_at is null
  for update;
  if not found then raise exception 'transaction_not_found'; end if;
  if v_old.type <> 'expense' or not v_old.is_itemized then raise exception 'not_itemized_transaction'; end if;
  if p_amount_minor <= 0 or p_amount_minor > 1000000000000 then raise exception 'invalid_amount'; end if;
  if jsonb_typeof(p_items) <> 'array' then raise exception 'invalid_items'; end if;
  v_count := jsonb_array_length(p_items);
  if v_count < 1 or v_count > 50 then raise exception 'invalid_items'; end if;

  perform 1 from public.accounts
  where id in (v_old.account_id, p_account_id)
  order by id for update;
  select * into v_old_account from public.accounts where id = v_old.account_id and user_id = p_user_id;
  select * into v_new_account from public.accounts
  where id = p_account_id and user_id = p_user_id and is_archived = false;
  if not found or v_new_account.type not in ('bank', 'cash', 'credit_card') then
    raise exception 'account_not_eligible';
  end if;
  if v_old_account.currency <> v_new_account.currency then raise exception 'currency_mismatch'; end if;

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    v_item_id := nullif(v_item->>'id', '')::uuid;
    v_item_name := nullif(btrim(v_item->>'name'), '');
    v_brand := nullif(btrim(v_item->>'brand'), '');
    v_category_id := nullif(v_item->>'categoryId', '')::uuid;
    v_item_amount := nullif(v_item->>'amountMinor', '')::bigint;
    if v_item_name is null or char_length(v_item_name) > 200
       or (v_brand is not null and char_length(v_brand) > 120)
       or v_category_id is null or v_item_amount is null or v_item_amount <= 0 then
      raise exception 'invalid_items';
    end if;
    perform 1 from public.categories
      where id = v_category_id and (user_id is null or user_id = p_user_id)
        and archived_at is null;
    if not found then raise exception 'category_not_found'; end if;

    if v_item_id is null then
      insert into public.transaction_items (
        transaction_id, user_id, item_name, brand, amount_minor, category_id
      ) values (p_transaction_id, p_user_id, v_item_name, v_brand, v_item_amount, v_category_id)
      returning id into v_item_id;
    else
      if v_item_id = any(v_item_ids) then raise exception 'duplicate_item_id'; end if;
      select * into strict v_old_item from public.transaction_items
      where id = v_item_id and transaction_id = p_transaction_id and user_id = p_user_id
        and deleted_at is null
      for update;
      select coalesce(sum(amount_minor), 0) into v_refund_total
      from public.transactions where refund_of_item_id = v_item_id and deleted_at is null;
      if v_refund_total > 0 and
         (v_old_item.amount_minor <> v_item_amount or v_old_item.category_id <> v_category_id) then
        raise exception 'item_has_refunds';
      end if;
      update public.transaction_items set item_name = v_item_name, brand = v_brand,
        amount_minor = v_item_amount, category_id = v_category_id, updated_at = now()
      where id = v_item_id;
    end if;
    v_item_ids := array_append(v_item_ids, v_item_id);
    v_total := v_total + v_item_amount;
  end loop;
  if v_total <> p_amount_minor then raise exception 'item_total_mismatch'; end if;

  if exists (
    select 1 from public.transaction_items i
    where i.transaction_id = p_transaction_id and i.user_id = p_user_id
      and i.deleted_at is null and not (i.id = any(v_item_ids))
      and exists (
        select 1 from public.transactions r
        where r.refund_of_item_id = i.id and r.user_id = p_user_id and r.deleted_at is null
      )
  ) then
    raise exception 'item_has_refunds';
  end if;
  update public.transaction_items set deleted_at = now(), updated_at = now()
  where transaction_id = p_transaction_id and user_id = p_user_id
    and deleted_at is null and not (id = any(v_item_ids));

  if v_old_account.type = 'credit_card' then
    update public.accounts set credit_used_minor = coalesce(credit_used_minor, 0) - v_old.amount_minor,
      updated_at = now() where id = v_old.account_id;
  else
    update public.accounts set balance_minor = balance_minor + v_old.amount_minor,
      updated_at = now() where id = v_old.account_id;
  end if;
  if v_new_account.type = 'credit_card' then
    update public.accounts set credit_used_minor = coalesce(credit_used_minor, 0) + p_amount_minor,
      updated_at = now() where id = p_account_id;
  else
    update public.accounts set balance_minor = balance_minor - p_amount_minor,
      updated_at = now() where id = p_account_id;
  end if;

  update public.transactions set account_id = p_account_id, amount_minor = p_amount_minor,
    currency = v_new_account.currency, category_id = null, item_name = p_item_name,
    merchant = p_merchant, description = p_description, occurred_at = p_occurred_at,
    updated_at = now()
  where id = p_transaction_id returning * into v_updated;
  insert into public.audit_log (user_id, actor, action, entity_type, entity_id, before, after)
  values (p_user_id, p_actor, 'update_itemized_transaction', 'transaction', p_transaction_id,
    jsonb_build_object('amount_minor', v_old.amount_minor, 'account_id', v_old.account_id),
    jsonb_build_object('amount_minor', p_amount_minor, 'account_id', p_account_id, 'item_count', v_count));
  return v_updated;
exception
  when no_data_found then raise exception 'transaction_item_not_found';
end;
$$;

create or replace function public.record_item_refund(
  p_user_id uuid,
  p_transaction_id uuid,
  p_item_id uuid,
  p_account_id uuid,
  p_amount_minor bigint,
  p_occurred_at timestamptz,
  p_description text default null,
  p_actor audit_actor default 'web'
)
returns public.transactions
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_parent public.transactions;
  v_item public.transaction_items;
  v_account public.accounts;
  v_refunded bigint;
  v_refund public.transactions;
begin
  if auth.uid() is not null and p_user_id <> auth.uid() then raise exception 'not_authorized'; end if;
  if p_amount_minor <= 0 then raise exception 'invalid_amount'; end if;
  select * into v_parent from public.transactions
  where id = p_transaction_id and user_id = p_user_id and type = 'expense'
    and is_itemized and deleted_at is null for update;
  if not found then raise exception 'transaction_not_found'; end if;
  select * into v_item from public.transaction_items
  where id = p_item_id and transaction_id = p_transaction_id and user_id = p_user_id
    and deleted_at is null for update;
  if not found then raise exception 'transaction_item_not_found'; end if;
  select coalesce(sum(amount_minor), 0) into v_refunded
  from public.transactions where refund_of_item_id = p_item_id and user_id = p_user_id
    and type = 'income' and deleted_at is null;
  if v_refunded + p_amount_minor > v_item.amount_minor then
    raise exception 'refund_exceeds_item_amount';
  end if;
  select * into v_account from public.accounts
  where id = p_account_id and user_id = p_user_id
    and type in ('bank', 'cash', 'credit_card') and is_archived = false for update;
  if not found then raise exception 'account_not_eligible'; end if;
  if v_account.currency <> v_parent.currency then raise exception 'currency_mismatch'; end if;

  insert into public.transactions (
    user_id, account_id, type, amount_minor, currency, category_id,
    item_name, merchant, description, occurred_at, refund_of_item_id
  ) values (
    p_user_id, p_account_id, 'income', p_amount_minor, v_account.currency,
    v_item.category_id, 'Refund · ' || v_item.item_name, v_parent.merchant,
    p_description, p_occurred_at, p_item_id
  ) returning * into v_refund;
  if v_account.type = 'credit_card' then
    update public.accounts set credit_used_minor = coalesce(credit_used_minor, 0) - p_amount_minor,
      updated_at = now() where id = p_account_id;
  else
    update public.accounts set balance_minor = balance_minor + p_amount_minor,
      updated_at = now() where id = p_account_id;
  end if;
  insert into public.audit_log (user_id, actor, action, entity_type, entity_id, before, after)
  values (p_user_id, p_actor, 'record_item_refund', 'transaction', v_refund.id,
    null, jsonb_build_object('purchaseTransactionId', p_transaction_id, 'itemId', p_item_id,
      'amount_minor', p_amount_minor, 'account_id', p_account_id));
  return v_refund;
end;
$$;

create or replace function public.delete_item_refund(
  p_user_id uuid,
  p_transaction_id uuid,
  p_actor audit_actor default 'web'
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_refund public.transactions;
  v_account public.accounts;
begin
  if auth.uid() is not null and p_user_id <> auth.uid() then raise exception 'not_authorized'; end if;
  select * into v_refund from public.transactions
  where id = p_transaction_id and user_id = p_user_id and type = 'income'
    and refund_of_item_id is not null and deleted_at is null for update;
  if not found then raise exception 'transaction_not_found'; end if;
  select * into v_account from public.accounts
  where id = v_refund.account_id and user_id = p_user_id for update;
  if not found then raise exception 'account_not_eligible'; end if;
  if v_account.type = 'credit_card' then
    update public.accounts set credit_used_minor = coalesce(credit_used_minor, 0) + v_refund.amount_minor,
      updated_at = now() where id = v_refund.account_id;
  else
    update public.accounts set balance_minor = balance_minor - v_refund.amount_minor,
      updated_at = now() where id = v_refund.account_id;
  end if;
  update public.transactions set deleted_at = now(), updated_at = now() where id = p_transaction_id;
  insert into public.audit_log (user_id, actor, action, entity_type, entity_id, before, after)
  values (p_user_id, p_actor, 'delete_item_refund', 'transaction', p_transaction_id,
    jsonb_build_object('item_id', v_refund.refund_of_item_id, 'amount_minor', v_refund.amount_minor), null);
end;
$$;

create or replace function public.delete_itemized_transaction(
  p_user_id uuid,
  p_transaction_id uuid,
  p_actor audit_actor default 'web'
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_txn public.transactions;
  v_refund public.transactions;
  v_account public.accounts;
begin
  if auth.uid() is not null and p_user_id <> auth.uid() then raise exception 'not_authorized'; end if;
  select * into v_txn from public.transactions
  where id = p_transaction_id and user_id = p_user_id and type = 'expense'
    and is_itemized and deleted_at is null for update;
  if not found then raise exception 'transaction_not_found'; end if;

  -- Lock every affected account in a stable order before applying reversals.
  perform 1 from public.accounts a
  where a.id = v_txn.account_id or a.id in (
    select r.account_id from public.transactions r
    join public.transaction_items i on i.id = r.refund_of_item_id
    where i.transaction_id = p_transaction_id and r.user_id = p_user_id
      and r.deleted_at is null
  )
  order by a.id for update;

  for v_refund in
    select r.* from public.transactions r
    join public.transaction_items i on i.id = r.refund_of_item_id
    where i.transaction_id = p_transaction_id and r.user_id = p_user_id
      and r.deleted_at is null
    order by r.id for update
  loop
    select * into v_account from public.accounts where id = v_refund.account_id;
    if v_account.type = 'credit_card' then
      update public.accounts set credit_used_minor = coalesce(credit_used_minor, 0) + v_refund.amount_minor,
        updated_at = now() where id = v_refund.account_id;
    else
      update public.accounts set balance_minor = balance_minor - v_refund.amount_minor,
        updated_at = now() where id = v_refund.account_id;
    end if;
    update public.transactions set deleted_at = now(), updated_at = now() where id = v_refund.id;
    insert into public.audit_log (user_id, actor, action, entity_type, entity_id, before, after)
    values (p_user_id, p_actor, 'delete_item_refund_on_purchase_delete', 'transaction', v_refund.id,
      jsonb_build_object('item_id', v_refund.refund_of_item_id, 'amount_minor', v_refund.amount_minor), null);
  end loop;

  select * into v_account from public.accounts where id = v_txn.account_id;
  if v_account.type = 'credit_card' then
    update public.accounts set credit_used_minor = coalesce(credit_used_minor, 0) - v_txn.amount_minor,
      updated_at = now() where id = v_txn.account_id;
  else
    update public.accounts set balance_minor = balance_minor + v_txn.amount_minor,
      updated_at = now() where id = v_txn.account_id;
  end if;
  update public.transactions set deleted_at = now(), updated_at = now() where id = p_transaction_id;
  insert into public.audit_log (user_id, actor, action, entity_type, entity_id, before, after)
  values (p_user_id, p_actor, 'delete_itemized_transaction', 'transaction', p_transaction_id,
    jsonb_build_object('amount_minor', v_txn.amount_minor, 'account_id', v_txn.account_id), null);
end;
$$;

-- Keep MCP/Spensa on the same expiring, single-use pending confirmation row.
-- Only the confirmation executor differs for this new command type.
create or replace function public.confirm_itemized_transaction(
  p_user_id uuid,
  p_confirmation_id uuid,
  p_actor audit_actor default 'spensa'
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_confirmation public.pending_confirmations;
  v_payload jsonb;
  v_txn public.transactions;
  v_target public.transactions;
  v_result jsonb;
begin
  if auth.uid() is not null and p_user_id <> auth.uid() then raise exception 'not_authorized'; end if;
  select * into v_confirmation from public.pending_confirmations
  where id = p_confirmation_id and user_id = p_user_id for update;
  if not found then raise exception 'confirmation_not_found'; end if;
  if v_confirmation.status <> 'pending' then raise exception 'confirmation_not_pending'; end if;
  if v_confirmation.expires_at <= now() then
    update public.pending_confirmations set status = 'expired' where id = p_confirmation_id;
    return jsonb_build_object('error', 'confirmation_expired');
  end if;
  v_payload := v_confirmation.payload;
  if v_confirmation.command_type = 'createItemizedTransaction' then
    v_txn := public.create_itemized_transaction(
      p_user_id,
      (v_payload->>'accountId')::uuid,
      (v_payload->>'amountMinor')::bigint,
      nullif(v_payload->>'merchant', ''),
      nullif(v_payload->>'itemName', ''),
      nullif(v_payload->>'description', ''),
      (v_payload->>'occurredAt')::timestamptz,
      v_payload->'items',
      p_actor
    );
    v_result := to_jsonb(v_txn);
  elsif v_confirmation.command_type = 'deleteTransaction' then
    select * into v_target from public.transactions
    where id = (v_payload->>'transactionId')::uuid and user_id = p_user_id and deleted_at is null
    for update;
    if not found then raise exception 'transaction_not_found'; end if;
    if v_target.is_itemized then
      perform public.delete_itemized_transaction(p_user_id, v_target.id, p_actor);
    elsif v_target.refund_of_item_id is not null then
      perform public.delete_item_refund(p_user_id, v_target.id, p_actor);
    else
      raise exception 'unsupported_command_type';
    end if;
    v_result := jsonb_build_object('deleted', true, 'transactionId', v_target.id);
  elsif v_confirmation.command_type = 'updateTransaction' and jsonb_typeof(v_payload->'items') = 'array' then
    select * into v_target from public.transactions
    where id = (v_payload->>'transactionId')::uuid and user_id = p_user_id and deleted_at is null
    for update;
    if not found or not v_target.is_itemized then raise exception 'transaction_not_found'; end if;
    v_txn := public.update_itemized_transaction(
      p_user_id,
      v_target.id,
      (v_payload->>'accountId')::uuid,
      (v_payload->>'amountMinor')::bigint,
      nullif(v_payload->>'merchant', ''),
      nullif(v_payload->>'itemName', ''),
      nullif(v_payload->>'description', ''),
      (v_payload->>'occurredAt')::timestamptz,
      v_payload->'items',
      p_actor
    );
    v_result := to_jsonb(v_txn);
  else
    raise exception 'unsupported_command_type';
  end if;
  update public.pending_confirmations set status = 'confirmed', confirmed_at = now()
  where id = p_confirmation_id;
  insert into public.audit_log (user_id, actor, action, entity_type, entity_id, before, after)
  values (p_user_id, p_actor, 'command_confirmed', 'pending_confirmation', p_confirmation_id,
    null, jsonb_build_object('commandType', v_confirmation.command_type, 'result', v_result));
  return v_result;
end;
$$;

revoke execute on function public.create_itemized_transaction(uuid, uuid, bigint, text, text, text, timestamptz, jsonb, audit_actor) from public, anon;
grant execute on function public.create_itemized_transaction(uuid, uuid, bigint, text, text, text, timestamptz, jsonb, audit_actor) to authenticated, service_role;
revoke execute on function public.update_itemized_transaction(uuid, uuid, uuid, bigint, text, text, text, timestamptz, jsonb, audit_actor) from public, anon;
grant execute on function public.update_itemized_transaction(uuid, uuid, uuid, bigint, text, text, text, timestamptz, jsonb, audit_actor) to authenticated, service_role;
revoke execute on function public.record_item_refund(uuid, uuid, uuid, uuid, bigint, timestamptz, text, audit_actor) from public, anon;
grant execute on function public.record_item_refund(uuid, uuid, uuid, uuid, bigint, timestamptz, text, audit_actor) to authenticated, service_role;
revoke execute on function public.delete_item_refund(uuid, uuid, audit_actor) from public, anon;
grant execute on function public.delete_item_refund(uuid, uuid, audit_actor) to authenticated, service_role;
revoke execute on function public.delete_itemized_transaction(uuid, uuid, audit_actor) from public, anon;
grant execute on function public.delete_itemized_transaction(uuid, uuid, audit_actor) to authenticated, service_role;
revoke execute on function public.confirm_itemized_transaction(uuid, uuid, audit_actor) from public, anon;
grant execute on function public.confirm_itemized_transaction(uuid, uuid, audit_actor) to authenticated, service_role;

comment on table public.transaction_items is
  'Product/category detail for one expense transaction. Child rows are not financial movements; their active amount_minor values sum to the single parent transaction.';
comment on column public.transactions.refund_of_item_id is
  'For an income-type refund movement only: the original purchase item. Such rows offset expense/category spending and are not income.';
