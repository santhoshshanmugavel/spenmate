-- Run with the migration in a rollback-only local transaction.
DO $$
DECLARE
  u uuid := gen_random_uuid(); other_user uuid := gen_random_uuid();
  account uuid := gen_random_uuid(); category uuid := gen_random_uuid();
  canonical uuid; private_id uuid := gen_random_uuid(); row_id uuid;
  confirmation uuid := gen_random_uuid(); name text; result public.transactions;
BEGIN
  INSERT INTO auth.users(id, email) VALUES (u, u::text || '@merchant-test.invalid'), (other_user, other_user::text || '@merchant-test.invalid');
  INSERT INTO public.accounts(id,user_id,type,name,currency,balance_minor)
    VALUES(account,u,'bank','Merchant test','INR',1000000);
  INSERT INTO public.categories(id,user_id,name) VALUES(category,u,'Merchant test groceries');
  SELECT id INTO STRICT canonical FROM public.merchants WHERE user_id IS NULL AND normalized_name='instamart';

  FOREACH name IN ARRAY ARRAY['Instamart','INSTAMART','SWIGGY INSTAMART','Swiggy Instamart Online','Instamart order #261211IMALR00409','UPI/INSTAMART/123456789','Instamart 123456789'] LOOP
    ASSERT public.resolve_merchant_identity(u,name)=canonical, 'canonical/alias/reference normalization failed';
  END LOOP;
  ASSERT public.resolve_merchant_identity(u,'Instamart Pharmacy') IS NULL, 'partial-name false positive';
  ASSERT public.resolve_merchant_identity(u,'instamart.biz') IS NULL, 'unverified website false positive';
  ASSERT public.resolve_merchant_identity(u,'Instamart.fake.in') IS NULL, 'unverified subdomain false positive';
  ASSERT public.resolve_merchant_identity(u,'instamart.in')=canonical, 'verified website did not match';
  ASSERT public.resolve_merchant_identity(u,'Unknown Store') IS NULL, 'unknown false positive';
  ASSERT public.resolve_merchant_identity(u,'Swiggy') IS DISTINCT FROM canonical, 'parent brand confused with Instamart';

  -- Manual create RPC: identity is in the returned row, not linked later.
  result := public.create_transaction(u,account,'expense',10900,category,now(),'Groundnut','Instamart','manual','web');
  ASSERT result.merchant_identity_id=canonical, 'manual create not linked atomically';

  -- Proposal/confirmation takes the database path, not the TypeScript command.
  INSERT INTO public.pending_confirmations(id,user_id,source,command_type,payload,preview,expires_at)
  VALUES(confirmation,u,'spensa','createTransaction',
    jsonb_build_object('type','expense','accountId',account,'categoryId',category,'amountMinor',10000,'merchant','Instamart','occurredAt',now()),'{}',now()+interval '1 hour');
  -- confirm_command requires an authenticated owner context (H2); this test
  -- runs as postgres, so supply the JWT claims auth.uid() reads.
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', u, 'role', 'authenticated')::text, true);
  PERFORM public.confirm_command(u,confirmation,'spensa');
  PERFORM set_config('request.jwt.claims', '', true);
  ASSERT EXISTS(SELECT 1 FROM public.transactions WHERE user_id=u AND amount_minor=10000 AND merchant_identity_id=canonical), 'confirmation bypassed resolver';

  -- Receipt, bank/CSV, Gmail and bulk write boundaries all use the same trigger.
  FOREACH name IN ARRAY ARRAY['receipt','bank import','gmail','bulk import'] LOOP
    INSERT INTO public.transactions(user_id,account_id,type,amount_minor,currency,category_id,merchant,description,occurred_at)
    VALUES(u,account,'expense',3000,'INR',category,'SWIGGY INSTAMART',name,now()) RETURNING id INTO row_id;
    ASSERT (SELECT merchant_identity_id=canonical FROM public.transactions WHERE id=row_id), 'import write bypassed resolver';
  END LOOP;

  -- Split batch: resolve distinct merchant once, reuse identity across all lines.
  WITH identity AS MATERIALIZED (SELECT public.resolve_merchant_identity(u,'Instamart') id)
  INSERT INTO public.transactions(user_id,account_id,type,amount_minor,currency,category_id,merchant,description,occurred_at,merchant_identity_id)
  SELECT u,account,'expense',amount,'INR',category,'Instamart','eight-line invoice',now(),identity.id
  FROM unnest(ARRAY[10900,10000,23800,3000,3300,1199,5200,2900]) amount CROSS JOIN identity;
  ASSERT (SELECT count(*)=8 AND sum(amount_minor)=60299 AND count(DISTINCT merchant_identity_id)=1 AND count(merchant_identity_id)=8 FROM public.transactions WHERE user_id=u AND description='eight-line invoice'), 'split batch inconsistent';

  -- Backfill cannot change financial data or overwrite an existing association.
  INSERT INTO public.transactions(user_id,account_id,type,amount_minor,currency,category_id,merchant,occurred_at)
  VALUES(u,account,'expense',5200,'INR',category,'Unknown Store',now()) RETURNING id INTO row_id;
  ASSERT (SELECT merchant_identity_id IS NULL FROM public.transactions WHERE id=row_id), 'unknown must use fallback';
  UPDATE public.transactions SET merchant='Instamart' WHERE id=row_id;
  ASSERT (SELECT merchant_identity_id=canonical AND amount_minor=5200 FROM public.transactions WHERE id=row_id), 'eligible merchant update not resolved';
  UPDATE public.transactions SET merchant_identity_id=NULL WHERE id=row_id;
  UPDATE public.transactions t SET merchant_identity_id=public.resolve_merchant_identity(t.user_id,t.merchant)
  WHERE t.id=row_id AND t.merchant_identity_id IS NULL AND t.deleted_at IS NULL;
  ASSERT (SELECT merchant_identity_id=canonical AND amount_minor=5200 FROM public.transactions WHERE id=row_id), 'backfill not resolved';

  INSERT INTO public.merchants(id,user_id,canonical_name,normalized_name,aliases,verification_status)
  VALUES(private_id,other_user,'Private Instamart','instamart','{}','user_confirmed');
  ASSERT public.resolve_merchant_identity(u,'Instamart')=canonical, 'other-user private identity leaked';
  UPDATE public.merchants SET user_id=u WHERE id=private_id;
  ASSERT public.resolve_merchant_identity(u,'Instamart')=private_id, 'deliberate private correction not honored';
  UPDATE public.transactions SET merchant='Unknown Store' WHERE id=row_id;
  ASSERT (SELECT merchant_identity_id=canonical FROM public.transactions WHERE id=row_id), 'existing identity overwritten';

  INSERT INTO public.merchants(canonical_name,normalized_name,aliases,verification_status)
  VALUES('Conflicting Catalogue','conflicting catalogue',ARRAY['swiggy instamart online'],'curated');
  ASSERT public.resolve_merchant_identity(u,'Swiggy Instamart Online') IS NULL, 'ambiguous alias matched';

  -- Authenticated RLS and owner guard, including nested definer-RPC calls.
  PERFORM set_config('request.jwt.claim.sub',u::text,true);
  BEGIN
    PERFORM public.resolve_merchant_identity(other_user,'Instamart');
    RAISE EXCEPTION 'owner mismatch was not rejected';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM set_config('request.jwt.claim.sub','',true);
  CREATE TEMP TABLE merchant_backfill_test_cases(transaction_id uuid, expected_merchant_id uuid, amount_minor bigint) ON COMMIT DROP;
  INSERT INTO public.transactions(user_id,account_id,type,amount_minor,currency,category_id,merchant,occurred_at)
  VALUES(u,account,'expense',2900,'INR',category,'SWIGGY INSTAMART',now()) RETURNING id INTO row_id;
  UPDATE public.transactions SET merchant_identity_id=NULL WHERE id=row_id;
  INSERT INTO merchant_backfill_test_cases VALUES(row_id,canonical,2900);
  INSERT INTO public.transactions(user_id,account_id,type,amount_minor,currency,category_id,merchant,occurred_at)
  VALUES(u,account,'expense',1199,'INR',category,'Instamart.biz',now()) RETURNING id INTO row_id;
  INSERT INTO merchant_backfill_test_cases VALUES(row_id,NULL,1199);
  INSERT INTO public.merchants(canonical_name,normalized_name,website_domain,verification_status,identity_source)
  VALUES('Instamart','instamart','instamart.swiggy.com','curated','seed');
  INSERT INTO public.merchants(canonical_name,normalized_name,website_domain,aliases,verification_status,identity_source,created_at)
  VALUES('Duplicate Test Brand','duplicate test brand','duplicate-test.invalid',ARRAY['duplicate verified alias one'],'curated','seed','2026-01-01'),
    ('Duplicate Test Brand','duplicate test brand','duplicate-test.invalid',ARRAY['duplicate verified alias two'],'curated','seed','2026-02-01');
  RAISE NOTICE 'PASS: merchant normalization, manual RPC, confirmation, imports, eight splits, fallback, correction, ambiguity, ownership';
END;
$$;
