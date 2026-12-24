-- Add a realistic transaction feed and Smart Save activity for the one
-- explicitly selected Spencare sandbox account. Existing accounts/balances
-- are left untouched. Smart Save captures use the production RPC so account
-- selection, reservation checks, event immutability, and the outbox stay valid.

do $$
declare
  v_user uuid;
  v_account uuid := 'aa000000-0000-4000-8000-000000000001';
  v_config uuid := 'aa000000-0000-4000-8000-000000000002';
  v_category_food uuid;
  v_category_bills uuid;
  v_category_housing uuid;
  v_category_shopping uuid;
  v_category_transport uuid;
  v_category_subscriptions uuid;
  v_category_income uuid;
  v_bigbasket uuid;
  v_tata_power uuid;
  v_amazon uuid;
  v_zomato uuid;
  v_netflix uuid;
  v_airtel uuid;
  v_zepto uuid;
  v_flipkart uuid;
  v_swiggy uuid;
  v_uber uuid;
  v_config_snapshot jsonb;
  v_tx record;
begin
  select id into v_user from auth.users
   where lower(email) = lower('santhosh.shanmugavel32@gmail.com');
  if v_user is null or (select count(*) from auth.users where lower(email) = lower('santhosh.shanmugavel32@gmail.com')) <> 1 then
    raise exception 'Expected exactly one target account';
  end if;

  select id into v_category_food from categories where user_id=v_user and name='Food & Dining';
  select id into v_category_bills from categories where user_id=v_user and name='Bills & Utilities';
  select id into v_category_housing from categories where user_id=v_user and name='Housing';
  select id into v_category_shopping from categories where user_id=v_user and name='Shopping';
  select id into v_category_transport from categories where user_id=v_user and name='Transport';
  select id into v_category_subscriptions from categories where user_id=v_user and name='Subscriptions';
  select id into v_category_income from categories where user_id=v_user and name='Income';

  select id into v_bigbasket from merchants where user_id is null and normalized_name='bigbasket' limit 1;
  select id into v_tata_power from merchants where user_id is null and normalized_name='tata power' limit 1;
  select id into v_amazon from merchants where user_id is null and normalized_name='amazon' limit 1;
  select id into v_zomato from merchants where user_id is null and normalized_name='zomato' limit 1;
  select id into v_netflix from merchants where user_id is null and normalized_name='netflix' limit 1;
  select id into v_airtel from merchants where user_id is null and normalized_name='airtel' limit 1;
  select id into v_zepto from merchants where user_id is null and normalized_name='zepto' limit 1;
  select id into v_flipkart from merchants where user_id is null and normalized_name='flipkart' limit 1;
  select id into v_swiggy from merchants where user_id is null and normalized_name='swiggy' limit 1;
  select id into v_uber from merchants where user_id is null and normalized_name='uber' limit 1;

  if v_category_food is null or v_category_bills is null or v_category_housing is null
    or v_category_shopping is null or v_category_transport is null or v_category_subscriptions is null or v_category_income is null
    or v_bigbasket is null or v_tata_power is null or v_amazon is null or v_zomato is null
    or v_netflix is null or v_airtel is null or v_zepto is null or v_flipkart is null
    or v_swiggy is null or v_uber is null then
    raise exception 'A required category or curated merchant is missing';
  end if;

  insert into accounts (id,user_id,type,name,currency,balance_minor)
  values (v_account,v_user,'bank','Daily Spending','INR',50000000)
  on conflict (id) do update set balance_minor=excluded.balance_minor;

  -- Salary, housing, groceries, dining, utilities, subscriptions, shopping,
  -- and transport across the last four months. Every expense below the
  -- Smart Save threshold is naturally omitted by the calculation engine.
  insert into transactions
    (id,user_id,account_id,type,amount_minor,currency,category_id,merchant,description,occurred_at,item_name,merchant_identity_id)
  values
    ('aa000000-0000-4000-8000-000000000101',v_user,v_account,'income',18000000,'INR',v_category_income,'Acme Design Studio','September salary',date '2026-09-01','Monthly salary',null),
    ('aa000000-0000-4000-8000-000000000102',v_user,v_account,'expense',4500000,'INR',v_category_housing,'Property manager','September rent',date '2026-09-02','Apartment rent',null),
    ('aa000000-0000-4000-8000-000000000103',v_user,v_account,'expense',384500,'INR',v_category_food,'BigBasket','Weekly groceries',date '2026-09-06','Groceries',v_bigbasket),
    ('aa000000-0000-4000-8000-000000000104',v_user,v_account,'expense',148000,'INR',v_category_food,'Zomato','Dinner with friends',date '2026-09-13','Dinner order',v_zomato),
    ('aa000000-0000-4000-8000-000000000105',v_user,v_account,'expense',72900,'INR',v_category_transport,'Uber','Airport cab',date '2026-09-20','Airport ride',v_uber),
    ('aa000000-0000-4000-8000-000000000106',v_user,v_account,'income',18000000,'INR',v_category_income,'Acme Design Studio','October salary',date '2026-10-01','Monthly salary',null),
    ('aa000000-0000-4000-8000-000000000107',v_user,v_account,'expense',4500000,'INR',v_category_housing,'Property manager','October rent',date '2026-10-02','Apartment rent',null),
    ('aa000000-0000-4000-8000-000000000108',v_user,v_account,'expense',213800,'INR',v_category_food,'Zepto','Late-week top-up order',date '2026-10-09','Groceries and household essentials',v_zepto),
    ('aa000000-0000-4000-8000-000000000109',v_user,v_account,'expense',64900,'INR',v_category_subscriptions,'Netflix','Monthly streaming plan',date '2026-10-11','Streaming subscription',v_netflix),
    ('aa000000-0000-4000-8000-000000000110',v_user,v_account,'expense',839900,'INR',v_category_shopping,'Amazon','Work-from-home accessories',date '2026-10-18','Desk lamp and keyboard',v_amazon),
    ('aa000000-0000-4000-8000-000000000111',v_user,v_account,'expense',379900,'INR',v_category_bills,'Tata Power','October electricity bill',date '2026-10-22','Electricity bill',v_tata_power),
    ('aa000000-0000-4000-8000-000000000112',v_user,v_account,'income',18000000,'INR',v_category_income,'Acme Design Studio','November salary',date '2026-11-01','Monthly salary',null),
    ('aa000000-0000-4000-8000-000000000113',v_user,v_account,'expense',4500000,'INR',v_category_housing,'Property manager','November rent',date '2026-11-02','Apartment rent',null),
    ('aa000000-0000-4000-8000-000000000114',v_user,v_account,'expense',442600,'INR',v_category_food,'BigBasket','Monthly pantry order',date '2026-11-06','Groceries',v_bigbasket),
    ('aa000000-0000-4000-8000-000000000115',v_user,v_account,'expense',179500,'INR',v_category_food,'Swiggy','Lunch during a busy workday',date '2026-11-12','Lunch order',v_swiggy),
    ('aa000000-0000-4000-8000-000000000116',v_user,v_account,'expense',999900,'INR',v_category_shopping,'Flipkart','Replacement headphones',date '2026-11-18','Wireless headphones',v_flipkart),
    ('aa000000-0000-4000-8000-000000000117',v_user,v_account,'expense',119900,'INR',v_category_bills,'Airtel','Home broadband bill',date '2026-11-21','Broadband',v_airtel),
    ('aa000000-0000-4000-8000-000000000118',v_user,v_account,'income',18000000,'INR',v_category_income,'Acme Design Studio','December salary',date '2026-12-01','Monthly salary',null),
    ('aa000000-0000-4000-8000-000000000119',v_user,v_account,'expense',4500000,'INR',v_category_housing,'Property manager','December rent',date '2026-12-02','Apartment rent',null),
    ('aa000000-0000-4000-8000-000000000120',v_user,v_account,'expense',267500,'INR',v_category_food,'Zomato','Weekend dinner order',date '2026-12-05','Dinner delivery',v_zomato)
  on conflict (id) do nothing;

  insert into smart_save_configs (id,user_id,currency,exclusion_threshold_minor,tiers,is_enabled)
  values (
    v_config,v_user,'INR',600,
    '[{"minAmountMinor":600,"maxAmountMinor":9999,"roundUpToMinor":1000,"fixedContributionMinor":1000,"percentageNumerator":0,"percentageDenominator":1},{"minAmountMinor":10000,"maxAmountMinor":99999,"roundUpToMinor":1000,"fixedContributionMinor":2000,"percentageNumerator":0,"percentageDenominator":1},{"minAmountMinor":100000,"maxAmountMinor":999999,"roundUpToMinor":1000,"fixedContributionMinor":5000,"percentageNumerator":1,"percentageDenominator":100},{"minAmountMinor":1000000,"maxAmountMinor":null,"roundUpToMinor":1000,"fixedContributionMinor":10000,"percentageNumerator":1,"percentageDenominator":100}]'::jsonb,
    true
  )
  on conflict (user_id,currency) do update set is_enabled=true;

  select id into v_config from smart_save_configs where user_id=v_user and currency='INR';
  insert into smart_save_config_accounts (config_id,account_id,currency)
  values (v_config,v_account,'INR')
  on conflict (config_id,account_id) do nothing;

  select jsonb_build_object('id',v_config,'currency','INR','exclusionThresholdMinor',600,
    'tiers',(select tiers from smart_save_configs where id=v_config)) into v_config_snapshot;

  -- Use the real capture path for every sandbox bank expense. The captures are
  -- virtual reservations only and never change the account balance.
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  for v_tx in
    select id, amount_minor from transactions
     where user_id=v_user and account_id=v_account and type='expense'
       and occurred_at <= current_date and deleted_at is null
     order by occurred_at,id
  loop
    if v_tx.amount_minor >= 600 then
      perform public.capture_smart_save(
        v_user,v_tx.id,
        case
          when v_tx.amount_minor <= 9999 then ((v_tx.amount_minor + 999) / 1000) * 1000 - v_tx.amount_minor + 1000
          when v_tx.amount_minor <= 99999 then ((v_tx.amount_minor + 999) / 1000) * 1000 - v_tx.amount_minor + 2000
          when v_tx.amount_minor <= 999999 then ((v_tx.amount_minor + 999) / 1000) * 1000 - v_tx.amount_minor + 5000 + round(v_tx.amount_minor::numeric / 100)::bigint
          else ((v_tx.amount_minor + 999) / 1000) * 1000 - v_tx.amount_minor + 10000 + round(v_tx.amount_minor::numeric / 100)::bigint
        end,
        v_config_snapshot,'INR',v_account,'capture:'||v_tx.id::text
      );
    end if;
  end loop;

  -- Replace the one leftover scaffold label with a real merchant-backed entry.
  update transactions
     set merchant='Zomato', item_name='Coffee and breakfast',
         description='Coffee and breakfast order', merchant_identity_id=v_zomato
   where user_id=v_user and merchant='[Sample] Cafe';
end;
$$;
