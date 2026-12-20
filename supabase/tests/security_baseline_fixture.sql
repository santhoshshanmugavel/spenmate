-- Spencare Security Baseline Test Fixture
-- Creates two users with varied account types for authorization validation.
-- Run after migrations (excluding experimental shared-limit migration).

DO $$
DECLARE
  v_user_a uuid := '11111111-1111-1111-1111-111111111111'::uuid;
  v_user_b uuid := '22222222-2222-2222-2222-222222222222'::uuid;
  v_bank_a uuid;
  v_cc_a1 uuid;
  v_cc_a2 uuid;
  v_invest_a uuid;
  v_bank_b uuid;
BEGIN
  -- Clean up if re-running
  DELETE FROM public.accounts WHERE user_id IN (v_user_a, v_user_b);
  DELETE FROM public.security_settings WHERE user_id IN (v_user_a, v_user_b);
  DELETE FROM public.profiles WHERE user_id IN (v_user_a, v_user_b);
  DELETE FROM auth.users WHERE id IN (v_user_a, v_user_b);

  -- Create User A
  INSERT INTO auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
  VALUES (v_user_a, 'user-a@spencare.test', '{"display_name":"User A"}'::jsonb, now(), now(), now());

  -- handle_new_user trigger auto-creates profile and security_settings

  -- Create User B
  INSERT INTO auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
  VALUES (v_user_b, 'user-b@spencare.test', '{"display_name":"User B"}'::jsonb, now(), now(), now());

  -- handle_new_user trigger auto-creates profile and security_settings for User B too

  -- Create accounts for User A
  -- Bank account
  INSERT INTO public.accounts (id, user_id, type, name, currency, balance_minor)
  VALUES (gen_random_uuid(), v_user_a, 'bank', 'User A Bank', 'INR', 100000)
  RETURNING id INTO v_bank_a;

  -- Credit Card A1 (standalone)
  INSERT INTO public.accounts (id, user_id, type, name, currency, balance_minor, credit_limit_minor, credit_used_minor)
  VALUES (gen_random_uuid(), v_user_a, 'credit_card', 'User A Card 1', 'INR', 0, 500000, 100000)
  RETURNING id INTO v_cc_a1;

  -- Credit Card A2 (standalone)
  INSERT INTO public.accounts (id, user_id, type, name, currency, balance_minor, credit_limit_minor, credit_used_minor)
  VALUES (gen_random_uuid(), v_user_a, 'credit_card', 'User A Card 2', 'INR', 0, 300000, 50000)
  RETURNING id INTO v_cc_a2;

  -- Investment account
  INSERT INTO public.accounts (id, user_id, type, name, currency, balance_minor, market_value_minor)
  VALUES (gen_random_uuid(), v_user_a, 'investment', 'User A Investment', 'INR', 0, 200000)
  RETURNING id INTO v_invest_a;

  -- Create account for User B
  INSERT INTO public.accounts (id, user_id, type, name, currency, balance_minor)
  VALUES (gen_random_uuid(), v_user_b, 'bank', 'User B Bank', 'INR', 50000)
  RETURNING id INTO v_bank_b;

  RAISE NOTICE 'Fixture created:';
  RAISE NOTICE '  User A: %', v_user_a;
  RAISE NOTICE '  User B: %', v_user_b;
  RAISE NOTICE '  User A accounts: bank=%, cc1=%, cc2=%, investment=%', v_bank_a, v_cc_a1, v_cc_a2, v_invest_a;
  RAISE NOTICE '  User B accounts: bank=%', v_bank_b;
END $$;
