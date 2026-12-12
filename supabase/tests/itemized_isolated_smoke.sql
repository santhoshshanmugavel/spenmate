-- Run only against a disposable database, never production.
\set ON_ERROR_STOP on
begin;
insert into auth.users (id) values
  ('00000000-0000-0000-0000-000000000001'),
  ('00000000-0000-0000-0000-000000000002');
insert into public.accounts (id, user_id, type, name, currency, balance_minor) values
  ('10000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000001', 'bank', 'Fixture bank', 'INR', 100000);
insert into public.categories (id, user_id, name) values
  ('20000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000001', 'Groceries'),
  ('20000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000001', 'Snacks'),
  ('20000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000001', 'Personal Care'),
  ('20000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-000000000002', 'Private');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', true);
set local role authenticated;
select public.create_itemized_transaction(
  '00000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 45000,
  'Instamart', null, null, '2026-12-01T10:00:00Z',
  '[{"name":"Milk","amountMinor":6000,"categoryId":"20000000-0000-0000-0000-000000000001"},
    {"name":"Biscuits","amountMinor":8000,"categoryId":"20000000-0000-0000-0000-000000000002"},
    {"name":"Tomatoes","amountMinor":4000,"categoryId":"20000000-0000-0000-0000-000000000001"},
    {"name":"Shampoo","amountMinor":27000,"categoryId":"20000000-0000-0000-0000-000000000003"}]'::jsonb
);
set constraints all immediate;
set constraints all deferred;
reset role;
do $$
begin
  if (select balance_minor from public.accounts where id = '10000000-0000-0000-0000-000000000001') <> 55000 then
    raise exception 'purchase must debit 45000 exactly once';
  end if;
end $$;
set local role authenticated;
do $$
declare n integer; purchase uuid; item uuid;
begin
  select id into strict purchase from public.transactions where merchant = 'Instamart';
  select count(*) into n from public.transaction_items where transaction_id = purchase;
  if n <> 4 then raise exception 'expected four items, got %', n; end if;
  if (select sum(amount_minor) from public.transaction_items where transaction_id = purchase and category_id = '20000000-0000-0000-0000-000000000001') <> 10000 then
    raise exception 'incorrect grocery total';
  end if;
  if (select sum(amount_minor) from public.transaction_items where transaction_id = purchase) <> 45000
    or (select sum(amount_minor) from public.transaction_items where transaction_id = purchase and category_id = '20000000-0000-0000-0000-000000000002') <> 8000
    or (select sum(amount_minor) from public.transaction_items where transaction_id = purchase and category_id = '20000000-0000-0000-0000-000000000003') <> 27000 then
    raise exception 'incorrect item or category totals';
  end if;
  begin
    update public.transactions set is_itemized = false, deleted_at = now() where id = purchase;
    get diagnostics n = row_count;
    if n <> 0 then raise exception 'direct update bypassed policy'; end if;
  exception when insufficient_privilege then null;
  end;
  delete from public.transactions where id = purchase;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'direct delete bypassed policy'; end if;
  begin
    perform public.delete_transaction('00000000-0000-0000-0000-000000000001', purchase);
    raise exception 'legacy delete unexpectedly succeeded';
  exception when others then
    if sqlerrm <> 'itemized_transaction_requires_specialized_rpc' then raise; end if;
  end;
  begin
    perform public.update_transaction('00000000-0000-0000-0000-000000000001', purchase,
      '10000000-0000-0000-0000-000000000001', 45000,
      '20000000-0000-0000-0000-000000000001', now());
    raise exception 'legacy update unexpectedly succeeded';
  exception when others then
    if sqlerrm <> 'itemized_transaction_requires_specialized_rpc' then raise; end if;
  end;
  begin
    perform public.delete_transaction_legacy_itemized_guarded('00000000-0000-0000-0000-000000000001', purchase);
    raise exception 'private legacy RPC unexpectedly callable';
  exception when insufficient_privilege then null;
  end;
  select id into strict item from public.transaction_items where transaction_id = purchase and item_name = 'Milk';
  perform public.record_item_refund('00000000-0000-0000-0000-000000000001', purchase, item,
    '10000000-0000-0000-0000-000000000001', 2500, '2026-12-02T10:00:00Z');
  update public.transactions set refund_of_item_id = null where refund_of_item_id = item;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'direct refund update bypassed policy'; end if;
  begin
    perform public.record_item_refund('00000000-0000-0000-0000-000000000001', purchase, item,
      '10000000-0000-0000-0000-000000000001', 4000, '2026-12-02T10:00:00Z');
    raise exception 'over-refund unexpectedly succeeded';
  exception when others then
    if sqlerrm <> 'refund_exceeds_item_amount' then raise; end if;
  end;
  perform public.record_item_refund('00000000-0000-0000-0000-000000000001', purchase, item,
    '10000000-0000-0000-0000-000000000001', 3500, '2026-12-03T10:00:00Z');
  begin
    perform public.create_itemized_transaction(
      '00000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 1000,
      'invalid', null, null, now(),
      '[{"name":"Valid","amountMinor":500,"categoryId":"20000000-0000-0000-0000-000000000001"},
        {"name":"Private","amountMinor":500,"categoryId":"20000000-0000-0000-0000-000000000004"}]'::jsonb);
    raise exception 'foreign category unexpectedly succeeded';
  exception when others then
    if sqlerrm <> 'category_not_found' then raise; end if;
  end;
end $$;
reset role;
do $$
begin
  if (select balance_minor from public.accounts where id = '10000000-0000-0000-0000-000000000001') <> 61000 then
    raise exception 'account movement or rollback incorrect';
  end if;
  if (select count(*) from public.transactions where merchant = 'Instamart') <> 3 then
    raise exception 'purchase or refund missing';
  end if;
  if exists (select 1 from public.transactions where merchant = 'invalid') then
    raise exception 'failed child write did not roll back parent';
  end if;
  if (select count(*) from public.audit_log where action in ('create_itemized_transaction','record_item_refund')) <> 3 then
    raise exception 'expected audit entries';
  end if;
end $$;
insert into public.pending_confirmations (id, user_id, status, expires_at, command_type, source, preview, payload)
values ('30000000-0000-0000-0000-000000000001',
  '00000000-0000-0000-0000-000000000001', 'pending', now() + interval '1 hour',
  'createItemizedTransaction', 'spensa', '{}'::jsonb,
  '{"accountId":"10000000-0000-0000-0000-000000000001","amountMinor":1000,
    "merchant":"Confirmed purchase","occurredAt":"2026-12-01T10:00:00Z",
    "items":[{"name":"Bread","amountMinor":1000,"categoryId":"20000000-0000-0000-0000-000000000001"}]}'::jsonb);
set local role authenticated;
do $$
begin
  perform public.confirm_itemized_transaction('00000000-0000-0000-0000-000000000001',
    '30000000-0000-0000-0000-000000000001');
  begin
    perform public.confirm_itemized_transaction('00000000-0000-0000-0000-000000000001',
      '30000000-0000-0000-0000-000000000001');
    raise exception 'replay unexpectedly succeeded';
  exception when others then
    if sqlerrm <> 'confirmation_not_pending' then raise; end if;
  end;
end $$;
reset role;
do $$
begin
  if (select count(*) from public.transactions where merchant = 'Confirmed purchase') <> 1 then
    raise exception 'confirmation created duplicate transactions';
  end if;
end $$;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000002', true);
set local role authenticated;
do $$
begin
  if exists (select 1 from public.transaction_items) then raise exception 'cross-user item access'; end if;
end $$;
reset role;
delete from public.transactions where user_id = '00000000-0000-0000-0000-000000000001';
set constraints all immediate;
do $$
begin
  if exists (select 1 from public.transaction_items) then raise exception 'items not removed with account history'; end if;
end $$;
rollback;
