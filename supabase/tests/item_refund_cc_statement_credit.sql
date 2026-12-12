-- Run only against a disposable database after the full migration history.
-- Exercises CC item-refund ledger/statement-credit integration and rolls back.
\set ON_ERROR_STOP on
begin;

do $$
declare
  v_user uuid := gen_random_uuid();
  v_card uuid := gen_random_uuid();
  v_category uuid := gen_random_uuid();
  v_purchase public.transactions;
  v_item uuid;
  v_refund public.transactions;
  v_obligation json;
  v_next_obligation json;
  v_credit_count integer;
  v_application_total bigint;
  v_used bigint;
  v_second_credit_id uuid;
  v_second_refund public.transactions;
begin
  insert into auth.users (
    id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at
  ) values (
    v_user, 'authenticated', 'authenticated',
    'item-refund-' || v_user::text || '@spencare.test',
    '', now(), '{"provider":"email","providers":["email"]}', '{}', now(), now()
  );

  insert into public.accounts (
    id, user_id, type, name, currency, balance_minor, credit_limit_minor, credit_used_minor
  ) values (
    v_card, v_user, 'credit_card', 'QA Card', 'INR', 0, 100000, 0
  );
  insert into public.categories (id, user_id, name, is_system)
  values (v_category, v_user, 'QA groceries', false);

  perform set_config('request.jwt.claim.sub', v_user::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  v_purchase := public.create_itemized_transaction(
    v_user, v_card, 10000, 'QA store', 'QA purchase', null,
    '2026-12-01T00:15:00+05:30',
    jsonb_build_array(jsonb_build_object(
      'name', 'QA item', 'amountMinor', 10000, 'categoryId', v_category
    )),
    'web'
  );
  select id into strict v_item
    from public.transaction_items
   where transaction_id = v_purchase.id and deleted_at is null;

  v_obligation := public.upsert_cc_obligation(
    v_user, v_card, '2026-12-10', '2026-12-01', '2026-12-10', 10000, '2026-12-20'
  );

  v_refund := public.record_item_refund(
    v_user, v_purchase.id, v_item, v_card, 2500,
    '2026-12-05T10:00:00+05:30', 'QA card item refund', 'web'
  );

  select count(*) into v_credit_count
    from public.cc_statement_credits
   where user_id = v_user
     and item_refund_transaction_id = v_refund.id
     and reversed_at is null;
  if v_credit_count <> 1 then raise exception 'expected exactly one active item refund statement credit'; end if;

  select coalesce(sum(amount_applied_minor), 0) into v_application_total
    from public.cc_statement_credit_applications a
    join public.cc_statement_credits c on c.id = a.credit_id
   where a.user_id = v_user
     and c.item_refund_transaction_id = v_refund.id
     and a.reversed_at is null;
  if v_application_total <> 2500 then raise exception 'expected one 2500 statement credit application, got %', v_application_total; end if;

  select credit_used_minor into v_used from public.accounts where id = v_card and user_id = v_user;
  if v_used <> 7500 then raise exception 'card debt should be 7500 after a 2500 refund, got %', v_used; end if;

  -- A subsequent statement must be able to consume unapplied excess, while
  -- the source purchase's IST date still controls the original statement.
  v_second_refund := public.record_item_refund(
    v_user, v_purchase.id, v_item, v_card, 2000,
    '2026-12-07T10:00:00+05:30', 'QA excess card item refund', 'web'
  );
  select id into strict v_second_credit_id
    from public.cc_statement_credits
   where item_refund_transaction_id = v_second_refund.id and reversed_at is null;
  perform public.upsert_cc_obligation(
    v_user, v_card, '2027-01-10', '2026-12-11', '2027-01-10', 4000, '2027-01-20'
  );
  select coalesce(sum(amount_applied_minor), 0) into v_application_total
    from public.cc_statement_credit_applications
   where credit_id = v_second_credit_id and reversed_at is null;
  if v_application_total <> 3000 then
    raise exception 'new statement did not retry remaining item refund credit, got %', v_application_total;
  end if;

  perform public.delete_item_refund(v_user, v_refund.id, 'web');

  select count(*) into v_credit_count
    from public.cc_statement_credits
   where user_id = v_user
     and item_refund_transaction_id = v_refund.id
     and reversed_at is null;
  if v_credit_count <> 0 then raise exception 'refund deletion left active statement credit'; end if;

  select coalesce(sum(amount_applied_minor), 0) into v_application_total
    from public.cc_statement_credit_applications a
    join public.cc_statement_credits c on c.id = a.credit_id
   where a.user_id = v_user
     and c.item_refund_transaction_id = v_refund.id
     and a.reversed_at is null;
  if v_application_total <> 0 then raise exception 'refund deletion left an active credit application'; end if;

  select credit_used_minor into v_used from public.accounts where id = v_card and user_id = v_user;
  if v_used <> 10000 then raise exception 'deleting refund did not restore card debt, got %', v_used; end if;

  perform public.delete_item_refund(v_user, v_second_refund.id, 'web');

  -- Purchase deletion must also reverse item refund credits exactly once.
  v_refund := public.record_item_refund(
    v_user, v_purchase.id, v_item, v_card, 2500,
    '2026-12-06T10:00:00+05:30', 'QA second card item refund', 'web'
  );
  perform public.delete_itemized_transaction(v_user, v_purchase.id, 'web');
  select credit_used_minor into v_used from public.accounts where id = v_card and user_id = v_user;
  if v_used <> 0 then raise exception 'purchase deletion did not reverse purchase and refund, got %', v_used; end if;
  if exists (
    select 1 from public.cc_statement_credits
     where user_id = v_user and item_refund_transaction_id = v_refund.id and reversed_at is null
  ) then raise exception 'purchase deletion left active item refund credit'; end if;
end;
$$;

rollback;
