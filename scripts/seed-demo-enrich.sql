-- Demo account enrichment — spenmate@putsbox.com (Arjun Sharma)
-- Adds: 6 personal categories, 2 new commitments (Gym + Society),
--   ~50 more realistic Indian adult transactions across Oct–Dec,
--   Jan 2027 commitment occurrences, CC bill reserve notification,
--   bank reserve tracking, upcoming bills for new commitments.
-- Idempotent — safe to re-run.

DO $$
DECLARE
  demo_id UUID;

  -- ── Existing account IDs ───────────────────────────────────────────────
  a_hdfc UUID := 'd3100001-0000-4000-8000-000000000001';
  a_cash UUID := 'd3100003-0000-4000-8000-000000000003';
  a_cc   UUID := 'd3100004-0000-4000-8000-000000000004';

  -- ── Existing system categories ─────────────────────────────────────────
  cat_income        UUID;
  cat_groceries     UUID;
  cat_dining        UUID;
  cat_transport     UUID;
  cat_shopping      UUID;
  cat_bills         UUID;
  cat_health        UUID;
  cat_entertainment UUID;
  cat_travel        UUID;
  cat_other         UUID;

  -- ── Existing custom categories ─────────────────────────────────────────
  cat_rent UUID := 'd3550001-0000-4000-8000-000000000001';
  cat_fuel UUID := 'd3550002-0000-4000-8000-000000000002';
  cat_emi  UUID := 'd3550003-0000-4000-8000-000000000003';

  -- ── New custom categories ──────────────────────────────────────────────
  cat_personal_care    UUID := 'd3550004-0000-4000-8000-000000000001';
  cat_fitness          UUID := 'd3550005-0000-4000-8000-000000000001';
  cat_home_maintenance UUID := 'd3550006-0000-4000-8000-000000000001';
  cat_society          UUID := 'd3550007-0000-4000-8000-000000000001';
  cat_education        UUID := 'd3550008-0000-4000-8000-000000000001';
  cat_subscriptions    UUID := 'd3550009-0000-4000-8000-000000000001';

  -- ── New commitments ────────────────────────────────────────────────────
  c_gym     UUID := 'd3600006-0000-4000-8000-000000000001';
  c_society UUID := 'd3600007-0000-4000-8000-000000000001';

  -- ── Existing bill definitions (for new predictions) ───────────────────
  bd_jio     UUID := 'd6000001-0000-4000-8000-000000000001';
  bd_netflix UUID := 'd6000002-0000-4000-8000-000000000002';
  bd_spotify UUID := 'd6000003-0000-4000-8000-000000000003';
  bd_bescom  UUID := 'd6000004-0000-4000-8000-000000000004';

  -- ── New bill definitions ───────────────────────────────────────────────
  bd_gym     UUID := 'd6000005-0000-4000-8000-000000000001';
  bd_society UUID := 'd6000006-0000-4000-8000-000000000001';

BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);

  SELECT id INTO demo_id FROM auth.users WHERE email = 'spenmate@putsbox.com';
  IF demo_id IS NULL THEN RAISE EXCEPTION 'spenmate@putsbox.com not found'; END IF;
  PERFORM set_config('request.jwt.claim.sub', demo_id::text, true);

  SELECT id INTO cat_income        FROM categories WHERE name = 'Income'            AND user_id IS NULL;
  SELECT id INTO cat_groceries     FROM categories WHERE name = 'Groceries'         AND user_id IS NULL;
  SELECT id INTO cat_dining        FROM categories WHERE name = 'Dining'            AND user_id IS NULL;
  SELECT id INTO cat_transport     FROM categories WHERE name = 'Transport'         AND user_id IS NULL;
  SELECT id INTO cat_shopping      FROM categories WHERE name = 'Shopping'          AND user_id IS NULL;
  SELECT id INTO cat_bills         FROM categories WHERE name = 'Bills & Utilities' AND user_id IS NULL;
  SELECT id INTO cat_health        FROM categories WHERE name = 'Health'            AND user_id IS NULL;
  SELECT id INTO cat_entertainment FROM categories WHERE name = 'Entertainment'     AND user_id IS NULL;
  SELECT id INTO cat_travel        FROM categories WHERE name = 'Travel'            AND user_id IS NULL;
  SELECT id INTO cat_other         FROM categories WHERE name = 'Other'             AND user_id IS NULL;
  IF cat_income IS NULL THEN RAISE EXCEPTION 'System categories missing'; END IF;

  -- ═══════════════════════════════════════════════════════════════════════
  -- 1. NEW CUSTOM CATEGORIES
  -- ═══════════════════════════════════════════════════════════════════════
  INSERT INTO categories (id, user_id, name, icon, is_system) VALUES
    (cat_personal_care,    demo_id, 'Personal Care',     'scissors',       false),
    (cat_fitness,          demo_id, 'Gym & Fitness',     'dumbbell',       false),
    (cat_home_maintenance, demo_id, 'Home Maintenance',  'wrench',         false),
    (cat_society,          demo_id, 'Society Charges',   'building-2',     false),
    (cat_education,        demo_id, 'Education',         'graduation-cap', false),
    (cat_subscriptions,    demo_id, 'Subscriptions',     'refresh-cw',     false)
  ON CONFLICT (id) DO NOTHING;
  RAISE NOTICE 'Categories: done';

  -- ═══════════════════════════════════════════════════════════════════════
  -- 2. NEW COMMITMENTS (Gym + Society maintenance)
  -- ═══════════════════════════════════════════════════════════════════════
  INSERT INTO planned_commitments
    (id, user_id, name, category_id, amount_minor, amount_is_estimate, currency,
     payment_frequency, next_payment_date, status, tenure_type)
  VALUES
    (c_gym,     demo_id, 'Gold''s Gym',           cat_fitness,  150000, false, 'INR', 'monthly', '2027-01-01', 'active', 'none'),
    (c_society, demo_id, 'Prestige — Society Fee', cat_society,  250000, false, 'INR', 'monthly', '2027-01-10', 'active', 'none')
  ON CONFLICT (id) DO NOTHING;

  -- Oct–Dec occurrences for new commitments
  INSERT INTO planned_commitment_occurrences
    (id, commitment_id, user_id, due_date, amount_minor, reserved_minor, status)
  VALUES
    ('d3650006-0010-4000-8000-000000000001', c_gym,     demo_id, '2026-10-01', 150000, 150000, 'paid'),
    ('d3650006-0011-4000-8000-000000000001', c_gym,     demo_id, '2026-11-01', 150000, 150000, 'paid'),
    ('d3650006-0012-4000-8000-000000000001', c_gym,     demo_id, '2026-12-01', 150000, 150000, 'paid'),
    ('d3650006-0001-4000-8000-000000000001', c_gym,     demo_id, '2027-01-01', 150000,       0, 'upcoming'),
    ('d3650007-0010-4000-8000-000000000001', c_society, demo_id, '2026-10-10', 250000, 250000, 'paid'),
    ('d3650007-0011-4000-8000-000000000001', c_society, demo_id, '2026-11-10', 250000, 250000, 'paid'),
    ('d3650007-0012-4000-8000-000000000001', c_society, demo_id, '2026-12-10', 250000, 250000, 'paid'),
    ('d3650007-0001-4000-8000-000000000001', c_society, demo_id, '2027-01-10', 250000,       0, 'upcoming')
  ON CONFLICT (id) DO NOTHING;
  RAISE NOTICE 'New commitments + occurrences: done';

  -- ═══════════════════════════════════════════════════════════════════════
  -- 3. BILL DEFINITIONS + JAN 2027 PREDICTIONS for new commitments
  -- ═══════════════════════════════════════════════════════════════════════
  INSERT INTO bill_definitions
    (id, user_id, merchant_pattern, category_id, expected_amount_minor, expected_amount_tolerance_pct,
     recurrence_interval, detection_source)
  VALUES
    (bd_gym,     demo_id, 'Gold''s Gym',            cat_fitness,  150000, 2, 'monthly', 'manual'),
    (bd_society, demo_id, 'Prestige Society',        cat_society,  250000, 5, 'monthly', 'manual')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO bill_predictions
    (id, bill_definition_id, user_id, expected_date, expected_amount_minor, status)
  VALUES
    ('d6100005-0000-4000-8000-000000000001', bd_gym,     demo_id, '2027-01-01', 150000, 'open'),
    ('d6100006-0000-4000-8000-000000000001', bd_society, demo_id, '2027-01-10', 250000, 'open')
  ON CONFLICT (id) DO NOTHING;
  RAISE NOTICE 'Bill definitions + predictions: done';

  -- ═══════════════════════════════════════════════════════════════════════
  -- 4. ENRICHED TRANSACTIONS
  --    ~50 more across Oct–Dec, spread across both HDFC and CC,
  --    covering new categories and more Indian adult life texture.
  -- ═══════════════════════════════════════════════════════════════════════

  -- ── OCTOBER 2026 additions ─────────────────────────────────────────────
  INSERT INTO transactions (id, user_id, account_id, type, amount_minor, currency,
    category_id, merchant, description, occurred_at)
  VALUES
    -- Gym membership debit on 1st
    ('d3401001-0001-4000-8000-000000000001', demo_id, a_hdfc, 'expense', 150000, 'INR',
      cat_fitness, 'Gold''s Gym — Whitefield', 'Monthly membership', '2026-10-01'),
    -- Society maintenance on 10th
    ('d3401001-0010-4000-8000-000000000001', demo_id, a_hdfc, 'expense', 250000, 'INR',
      cat_society, 'Prestige Windsor Park', 'Society maintenance + parking', '2026-10-10'),
    -- Haircut + beard trim
    ('d3401001-0008-4000-8000-000000000001', demo_id, a_cash, 'expense', 42000, 'INR',
      cat_personal_care, 'Truefitt & Hill — VR Mall', 'Haircut + beard trim', '2026-10-08'),
    -- BookMyShow — Diwali movie (Jigra)
    ('d3401001-0011-4000-8000-000000000001', demo_id, a_cc, 'expense', 112000, 'INR',
      cat_entertainment, 'BookMyShow', 'Jigra — 2 tickets PVR Orion', '2026-10-11'),
    -- Car wash
    ('d3401001-0013-4000-8000-000000000001', demo_id, a_cash, 'expense', 29900, 'INR',
      cat_home_maintenance, 'Carnation Auto — Whitefield', 'Full car wash + wipe', '2026-10-13'),
    -- Swiggy Instamart midnight delivery
    ('d3401001-0019-4000-8000-000000000001', demo_id, a_cc, 'expense', 51200, 'INR',
      cat_groceries, 'Swiggy Instamart', 'Eggs + bread + juice (11 PM order)', '2026-10-19'),
    -- Zepto daily essentials
    ('d3401001-0023-4000-8000-000000000001', demo_id, a_cc, 'expense', 68400, 'INR',
      cat_groceries, 'Zepto', 'Milk, curd, fruits', '2026-10-23'),
    -- Plumber (bathroom tap fix)
    ('d3401001-0016-4000-8000-000000000001', demo_id, a_cash, 'expense', 85000, 'INR',
      cat_home_maintenance, 'UrbanClap Plumber', 'Bathroom tap + flush repair', '2026-10-16'),
    -- Udemy course (Python advanced)
    ('d3401001-0010-4000-8000-000000000002', demo_id, a_cc, 'expense', 44900, 'INR',
      cat_education, 'Udemy', 'Advanced Python + AWS course bundle', '2026-10-10'),
    -- PharmEasy order
    ('d3401001-0016-4000-8000-000000000002', demo_id, a_cc, 'expense', 83600, 'INR',
      cat_health, 'PharmEasy', 'Monthly prescription + supplements', '2026-10-16'),
    -- Namma Metro weekly top-up 2
    ('d3401001-0018-4000-8000-000000000001', demo_id, a_cash, 'expense', 24000, 'INR',
      cat_transport, 'Namma Metro', 'Weekly smart card top-up', '2026-10-18'),
    -- Rapido to friend Diwali event
    ('d3401001-0023-4000-8000-000000000002', demo_id, a_cash, 'expense', 18500, 'INR',
      cat_transport, 'Rapido', NULL, '2026-10-23'),
    -- YouTube Premium (annual renew)
    ('d3401001-0015-4000-8000-000000000003', demo_id, a_cc, 'expense', 169000, 'INR',
      cat_subscriptions, 'YouTube Premium', 'Annual family plan', '2026-10-15'),
    -- Diwali mithai + dry fruits
    ('d3401001-0019-4000-8000-000000000002', demo_id, a_cash, 'expense', 125000, 'INR',
      cat_shopping, 'Haldiram''s — Nexus Mall', 'Diwali mithai box + dry fruits for gifting', '2026-10-19'),
    -- BBMP property tax Q2
    ('d3401001-0031-4000-8000-000000000001', demo_id, a_hdfc, 'expense', 235000, 'INR',
      cat_bills, 'BBMP Online', 'Property tax Q2 2026', '2026-10-31')
  ON CONFLICT (id) DO NOTHING;

  -- ── NOVEMBER 2026 additions ────────────────────────────────────────────
  INSERT INTO transactions (id, user_id, account_id, type, amount_minor, currency,
    category_id, merchant, description, occurred_at)
  VALUES
    -- Gym
    ('d3402001-0001-4000-8000-000000000001', demo_id, a_hdfc, 'expense', 150000, 'INR',
      cat_fitness, 'Gold''s Gym — Whitefield', 'Monthly membership', '2026-11-01'),
    -- Society fee
    ('d3402001-0010-4000-8000-000000000001', demo_id, a_hdfc, 'expense', 250000, 'INR',
      cat_society, 'Prestige Windsor Park', 'Society maintenance + parking', '2026-11-10'),
    -- Salon — head massage + haircut
    ('d3402001-0020-4000-8000-000000000001', demo_id, a_cash, 'expense', 85000, 'INR',
      cat_personal_care, 'Enrich Salon', 'Haircut + head massage + beard shaping', '2026-11-20'),
    -- PVR movie
    ('d3402001-0007-4000-8000-000000000001', demo_id, a_cc, 'expense', 65000, 'INR',
      cat_entertainment, 'BookMyShow', 'Vettaiyan — 1 ticket + popcorn combo', '2026-11-07'),
    -- Zepto 2 orders
    ('d3402001-0012-4000-8000-000000000001', demo_id, a_cc, 'expense', 54800, 'INR',
      cat_groceries, 'Zepto', 'Weekly top-up essentials', '2026-11-12'),
    ('d3402001-0026-4000-8000-000000000001', demo_id, a_cc, 'expense', 61200, 'INR',
      cat_groceries, 'Zepto', 'Milk, curd, eggs, fruits', '2026-11-26'),
    -- Rapido multiple
    ('d3402001-0014-4000-8000-000000000001', demo_id, a_cash, 'expense', 22000, 'INR',
      cat_transport, 'Rapido', NULL, '2026-11-14'),
    ('d3402001-0028-4000-8000-000000000001', demo_id, a_cash, 'expense', 19500, 'INR',
      cat_transport, 'Rapido', NULL, '2026-11-28'),
    -- Uber
    ('d3402001-0017-4000-8000-000000000001', demo_id, a_cc, 'expense', 38200, 'INR',
      cat_transport, 'Uber', NULL, '2026-11-17'),
    -- Plumber — kitchen drain cleaning
    ('d3402001-0015-4000-8000-000000000001', demo_id, a_cash, 'expense', 50000, 'INR',
      cat_home_maintenance, 'Urban Company', 'Kitchen drain + bathroom deep clean', '2026-11-15'),
    -- PharmEasy
    ('d3402001-0024-4000-8000-000000000001', demo_id, a_cc, 'expense', 74200, 'INR',
      cat_health, 'PharmEasy', 'Prescription + Vitamin D3 + Iron', '2026-11-24'),
    -- Coursera subscription
    ('d3402001-0001-4000-8000-000000000002', demo_id, a_cc, 'expense', 169800, 'INR',
      cat_education, 'Coursera', 'Coursera Plus annual — ML + Cloud', '2026-11-01'),
    -- Swiggy Genie (sending parcel)
    ('d3402001-0009-4000-8000-000000000001', demo_id, a_cc, 'expense', 23500, 'INR',
      cat_transport, 'Swiggy Genie', 'Parcel delivery — office docs', '2026-11-09'),
    -- Swiggy food
    ('d3402001-0021-4000-8000-000000000001', demo_id, a_cc, 'expense', 94800, 'INR',
      cat_dining, 'Swiggy', 'Weekend biryani order', '2026-11-21'),
    -- Metro again
    ('d3402001-0025-4000-8000-000000000001', demo_id, a_cash, 'expense', 24000, 'INR',
      cat_transport, 'Namma Metro', 'Weekly smart card top-up', '2026-11-25'),
    -- Small freelance income
    ('d3402001-0028-4000-8000-000000000002', demo_id, a_hdfc, 'income', 500000, 'INR',
      cat_income, 'Self', 'Freelance code review — Toptal project', '2026-11-28')
  ON CONFLICT (id) DO NOTHING;

  -- ── DECEMBER 2026 additions ────────────────────────────────────────────
  INSERT INTO transactions (id, user_id, account_id, type, amount_minor, currency,
    category_id, merchant, description, occurred_at)
  VALUES
    -- Gym
    ('d3403001-0001-4000-8000-000000000001', demo_id, a_hdfc, 'expense', 150000, 'INR',
      cat_fitness, 'Gold''s Gym — Whitefield', 'Monthly membership', '2026-12-01'),
    -- Society fee
    ('d3403001-0010-4000-8000-000000000001', demo_id, a_hdfc, 'expense', 250000, 'INR',
      cat_society, 'Prestige Windsor Park', 'Society maintenance + parking', '2026-12-10'),
    -- Haircut + head spa pre-Christmas
    ('d3403001-0021-4000-8000-000000000001', demo_id, a_cash, 'expense', 95000, 'INR',
      cat_personal_care, 'Enrich Salon', 'Head spa + trim + beard', '2026-12-21'),
    -- BookMyShow — Pushpa 2 (everyone watched it)
    ('d3403001-0006-4000-8000-000000000001', demo_id, a_cc, 'expense', 134000, 'INR',
      cat_entertainment, 'BookMyShow', 'Pushpa 2 — 2 tickets IMAX + nachos', '2026-12-06'),
    -- Zepto 3 orders December
    ('d3403001-0005-4000-8000-000000000001', demo_id, a_cc, 'expense', 72400, 'INR',
      cat_groceries, 'Zepto', 'Weekly essentials delivery', '2026-12-05'),
    ('d3403001-0012-4000-8000-000000000002', demo_id, a_cc, 'expense', 83600, 'INR',
      cat_groceries, 'Zepto', 'Pre-Christmas grocery top-up', '2026-12-12'),
    ('d3403001-0024-4000-8000-000000000002', demo_id, a_cc, 'expense', 56800, 'INR',
      cat_groceries, 'Zepto', 'Milk, cheese, cold drinks for party', '2026-12-24'),
    -- PharmEasy
    ('d3403001-0017-4000-8000-000000000001', demo_id, a_cc, 'expense', 68500, 'INR',
      cat_health, 'PharmEasy', 'Prescription refill + sunscreen SPF50', '2026-12-17'),
    -- Car wash pre-Christmas
    ('d3403001-0024-4000-8000-000000000003', demo_id, a_cash, 'expense', 34900, 'INR',
      cat_home_maintenance, 'Carnation Auto', 'Full detailing + wash — pre-holiday', '2026-12-24'),
    -- Uber multiple
    ('d3403001-0009-4000-8000-000000000001', demo_id, a_cc, 'expense', 47800, 'INR',
      cat_transport, 'Uber', NULL, '2026-12-09'),
    ('d3403001-0024-4000-8000-000000000004', demo_id, a_cash, 'expense', 32500, 'INR',
      cat_transport, 'Uber', 'Airport drop for friend', '2026-12-24'),
    -- Metro
    ('d3403001-0015-4000-8000-000000000001', demo_id, a_cash, 'expense', 24000, 'INR',
      cat_transport, 'Namma Metro', 'Weekly smart card top-up', '2026-12-15'),
    -- Rapido
    ('d3403001-0029-4000-8000-000000000001', demo_id, a_cash, 'expense', 21500, 'INR',
      cat_transport, 'Rapido', NULL, '2026-12-29'),
    -- Swiggy Christmas special
    ('d3403001-0025-4000-8000-000000000001', demo_id, a_cc, 'expense', 143600, 'INR',
      cat_dining, 'Swiggy', 'Christmas family feast order', '2026-12-25'),
    -- Zomato Dec snacks
    ('d3403001-0030-4000-8000-000000000001', demo_id, a_cc, 'expense', 68900, 'INR',
      cat_dining, 'Zomato', NULL, '2026-12-30'),
    -- Hotstar subscription
    ('d3403001-0010-4000-8000-000000000002', demo_id, a_cc, 'expense', 149900, 'INR',
      cat_subscriptions, 'Disney+ Hotstar', 'Annual Super plan — IPL + movies', '2026-12-10'),
    -- Amazon for home decor / books
    ('d3403001-0011-4000-8000-000000000001', demo_id, a_cc, 'expense', 215400, 'INR',
      cat_shopping, 'Amazon', 'Books + home organizers + desk mat', '2026-12-11'),
    -- Year-end charity / donation
    ('d3403001-0030-4000-8000-000000000002', demo_id, a_hdfc, 'expense', 100000, 'INR',
      cat_other, 'Give India', 'Year-end donation — education NGO', '2026-12-30'),
    -- Rapido second trip
    ('d3403001-0016-4000-8000-000000000001', demo_id, a_cash, 'expense', 15500, 'INR',
      cat_transport, 'Rapido', NULL, '2026-12-16')
  ON CONFLICT (id) DO NOTHING;

  RAISE NOTICE 'Enriched transactions: done';

  -- ═══════════════════════════════════════════════════════════════════════
  -- 5. CREDIT CARD BILL RESERVE NOTIFICATION
  --    CC Dec statement ₹21,733 is due Jan 20. User sets aside money
  --    in HDFC — model as a "reserve" notification + pending_confirmation.
  -- ═══════════════════════════════════════════════════════════════════════
  INSERT INTO notifications (id, user_id, type, payload, read_at, created_at) VALUES
    ('d4600001-0011-4000-8000-000000000001', demo_id, 'credit_card_due',
      '{"account_name":"HDFC Regalia — xx9103","amount_minor":2173380,"due_date":"2027-01-20","days_until":27,"recommended_reserve_minor":2173380}'::jsonb,
      NULL,
      '2026-12-24 09:30:00+05:30'),
    ('d4600001-0012-4000-8000-000000000001', demo_id, 'bill_reminder',
      '{"commitment_name":"Gold''s Gym","amount_minor":150000,"due_date":"2027-01-01","days_until":8}'::jsonb,
      NULL,
      '2026-12-24 09:00:00+05:30'),
    ('d4600001-0013-4000-8000-000000000001', demo_id, 'bill_reminder',
      '{"commitment_name":"Prestige — Society Fee","amount_minor":250000,"due_date":"2027-01-10","days_until":17}'::jsonb,
      NULL,
      '2026-12-24 09:00:00+05:30'),
    ('d4600001-0014-4000-8000-000000000001', demo_id, 'budget_exceeded',
      '{"category":"Shopping","budget_minor":400000,"spent_minor":749700,"overage_minor":349700}'::jsonb,
      NULL,
      '2026-12-23 23:00:00+05:30'),
    ('d4600001-0015-4000-8000-000000000001', demo_id, 'goal_milestone',
      '{"goal_name":"Goa Trip — March 2027","percent":40,"amount_saved_minor":1100000,"target_minor":2500000}'::jsonb,
      '2026-12-30 09:00:00+05:30',
      '2026-12-29 20:01:00+05:30')
  ON CONFLICT (id) DO NOTHING;

  -- Deliveries for the new notifications
  INSERT INTO notification_deliveries (id, notification_id, channel, status, delivered_at, attempted_at) VALUES
    ('d5210001-0011-4000-8000-000000000001', 'd4600001-0011-4000-8000-000000000001', 'in_app', 'delivered', '2026-12-24 09:30:00+05:30', '2026-12-24 09:30:00+05:30'),
    ('d5210001-0012-4000-8000-000000000001', 'd4600001-0012-4000-8000-000000000001', 'in_app', 'delivered', '2026-12-24 09:00:00+05:30', '2026-12-24 09:00:00+05:30'),
    ('d5210001-0013-4000-8000-000000000001', 'd4600001-0013-4000-8000-000000000001', 'in_app', 'delivered', '2026-12-24 09:00:00+05:30', '2026-12-24 09:00:00+05:30'),
    ('d5210001-0014-4000-8000-000000000001', 'd4600001-0014-4000-8000-000000000001', 'in_app', 'delivered', '2026-12-23 23:00:00+05:30', '2026-12-23 23:00:00+05:30'),
    ('d5210001-0015-4000-8000-000000000001', 'd4600001-0015-4000-8000-000000000001', 'in_app', 'delivered', '2026-12-29 20:01:00+05:30', '2026-12-29 20:01:00+05:30')
  ON CONFLICT (id) DO NOTHING;

  RAISE NOTICE 'CC reserve notifications: done';

  -- ═══════════════════════════════════════════════════════════════════════
  -- 6. DECEMBER BUDGETS for new categories (Gym, Society, Personal Care,
  --    Education, Subscriptions — make Dec feel fully configured)
  -- ═══════════════════════════════════════════════════════════════════════
  INSERT INTO budgets (id, user_id, category_id, period_start, period_end, amount_minor) VALUES
    -- Oct budgets for new categories
    ('d3500022-0000-4000-8000-000000000001', demo_id, cat_fitness,          '2026-10-01', '2026-10-31', 150000),
    ('d3500023-0000-4000-8000-000000000001', demo_id, cat_society,          '2026-10-01', '2026-10-31', 250000),
    ('d3500024-0000-4000-8000-000000000001', demo_id, cat_personal_care,    '2026-10-01', '2026-10-31',  80000),
    ('d3500025-0000-4000-8000-000000000001', demo_id, cat_subscriptions,    '2026-10-01', '2026-10-31', 300000),
    -- Nov budgets
    ('d3500026-0000-4000-8000-000000000001', demo_id, cat_fitness,          '2026-11-01', '2026-11-30', 150000),
    ('d3500027-0000-4000-8000-000000000001', demo_id, cat_society,          '2026-11-01', '2026-11-30', 250000),
    ('d3500028-0000-4000-8000-000000000001', demo_id, cat_personal_care,    '2026-11-01', '2026-11-30',  80000),
    ('d3500029-0000-4000-8000-000000000001', demo_id, cat_education,        '2026-11-01', '2026-11-30', 200000),
    ('d3500030-0000-4000-8000-000000000001', demo_id, cat_subscriptions,    '2026-11-01', '2026-11-30', 200000),
    -- Dec budgets
    ('d3500031-0000-4000-8000-000000000001', demo_id, cat_fitness,          '2026-12-01', '2026-12-31', 150000),
    ('d3500032-0000-4000-8000-000000000001', demo_id, cat_society,          '2026-12-01', '2026-12-31', 250000),
    ('d3500033-0000-4000-8000-000000000001', demo_id, cat_personal_care,    '2026-12-01', '2026-12-31', 100000),
    ('d3500034-0000-4000-8000-000000000001', demo_id, cat_subscriptions,    '2026-12-01', '2026-12-31', 350000),
    ('d3500035-0000-4000-8000-000000000001', demo_id, cat_home_maintenance, '2026-12-01', '2026-12-31',  80000)
  ON CONFLICT (id) DO NOTHING;
  RAISE NOTICE 'New budgets: done';

  RAISE NOTICE '✅ Enrichment complete — %', demo_id;
END $$;
