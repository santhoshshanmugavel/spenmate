-- Demo account seed — spenmate@putsbox.com (Arjun Sharma, Bangalore SWE)
-- Personalized 3-month journey: Oct (Diwali month), Nov (overspend recovery),
-- Dec (year-end splurge + Goa trip planned). Idempotent.

DO $$
DECLARE
  demo_id UUID;

  -- ── Accounts ───────────────────────────────────────────────────────────
  a_hdfc  UUID := 'd3100001-0000-4000-8000-000000000001'; -- primary savings
  a_kotak UUID := 'd3100002-0000-4000-8000-000000000002'; -- secondary / emergency
  a_cash  UUID := 'd3100003-0000-4000-8000-000000000003';
  a_cc    UUID := 'd3100004-0000-4000-8000-000000000004'; -- HDFC Regalia
  a_mf    UUID := 'd3100005-0000-4000-8000-000000000005'; -- Zerodha
  a_epfo  UUID := 'd3100006-0000-4000-8000-000000000006';

  -- ── Goals ──────────────────────────────────────────────────────────────
  g_emergency UUID := 'd3200001-0000-4000-8000-000000000001';
  g_goa       UUID := 'd3200002-0000-4000-8000-000000000002';
  g_laptop    UUID := 'd3200003-0000-4000-8000-000000000003';

  -- ── Commitments ────────────────────────────────────────────────────────
  c_jio     UUID := 'd3600001-0000-4000-8000-000000000001';
  c_netflix UUID := 'd3600002-0000-4000-8000-000000000002';
  c_spotify UUID := 'd3600003-0000-4000-8000-000000000003';
  c_bescom  UUID := 'd3600004-0000-4000-8000-000000000004';
  c_lic     UUID := 'd3600005-0000-4000-8000-000000000005';

  -- ── Vehicle + plan + loan + EPFO ───────────────────────────────────────
  v_honda UUID := 'd3800001-0000-4000-8000-000000000001';
  fp_goa  UUID := 'd4100001-0000-4000-8000-000000000001';
  e_emp   UUID := 'd4400001-0000-4000-8000-000000000001';

  -- ── Custom categories (Arjun-specific) ─────────────────────────────────
  cat_rent UUID := 'd3550001-0000-4000-8000-000000000001';
  cat_fuel UUID := 'd3550002-0000-4000-8000-000000000002';
  cat_emi  UUID := 'd3550003-0000-4000-8000-000000000003';

  -- ── System category IDs ────────────────────────────────────────────────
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

  -- ── Transfer leg IDs ───────────────────────────────────────────────────
  t_oct_cash_a UUID := 'd3400001-0003-4000-8000-000000000001';
  t_oct_cash_b UUID := 'd3400001-0003-4000-8000-000000000002';
  t_oct_mf_a   UUID := 'd3400001-0003-4000-8000-000000000003';
  t_oct_mf_b   UUID := 'd3400001-0003-4000-8000-000000000004';
  t_oct_cc_a   UUID := 'd3400001-0028-4000-8000-000000000001';
  t_oct_cc_b   UUID := 'd3400001-0028-4000-8000-000000000002';
  t_nov_cash_a UUID := 'd3400002-0003-4000-8000-000000000001';
  t_nov_cash_b UUID := 'd3400002-0003-4000-8000-000000000002';
  t_nov_mf_a   UUID := 'd3400002-0003-4000-8000-000000000003';
  t_nov_mf_b   UUID := 'd3400002-0003-4000-8000-000000000004';
  t_nov_cc_a   UUID := 'd3400002-0028-4000-8000-000000000001';
  t_nov_cc_b   UUID := 'd3400002-0028-4000-8000-000000000002';
  t_dec_cash_a UUID := 'd3400003-0003-4000-8000-000000000001';
  t_dec_cash_b UUID := 'd3400003-0003-4000-8000-000000000002';
  t_dec_mf_a   UUID := 'd3400003-0003-4000-8000-000000000003';
  t_dec_mf_b   UUID := 'd3400003-0003-4000-8000-000000000004';
  t_dec_cc_a   UUID := 'd3400003-0005-4000-8000-000000000001';
  t_dec_cc_b   UUID := 'd3400003-0005-4000-8000-000000000002';

BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);

  -- ── Resolve account ───────────────────────────────────────────────────
  SELECT id INTO demo_id FROM auth.users WHERE email = 'spenmate@putsbox.com';
  IF demo_id IS NULL THEN
    RAISE EXCEPTION 'spenmate@putsbox.com not found in auth.users';
  END IF;
  PERFORM set_config('request.jwt.claim.sub', demo_id::text, true);
  RAISE NOTICE 'Account: %', demo_id;

  -- ── System categories ─────────────────────────────────────────────────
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

  -- ── Custom categories ─────────────────────────────────────────────────
  INSERT INTO categories (id, user_id, name, icon, is_system) VALUES
    (cat_rent, demo_id, 'Rent',    'home',      false),
    (cat_fuel, demo_id, 'Fuel',    'fuel',      false),
    (cat_emi,  demo_id, 'Loan EMI','landmark',  false)
  ON CONFLICT (id) DO NOTHING;
  RAISE NOTICE 'Categories: done';

  -- ── Profile ───────────────────────────────────────────────────────────
  UPDATE profiles SET
    display_name            = 'Arjun Sharma',
    timezone                = 'Asia/Kolkata',
    income_amount_minor     = 10000000,
    income_frequency        = 'monthly',
    onboarding_completed_at = '2026-10-01 09:00:00+05:30'
  WHERE user_id = demo_id;

  -- ── Accounts ──────────────────────────────────────────────────────────
  INSERT INTO accounts (id, user_id, type, name, currency, balance_minor) VALUES
    (a_hdfc,  demo_id, 'bank', 'HDFC Savings — xx4821',  'INR', 1847320),
    (a_kotak, demo_id, 'bank', 'Kotak 811 — xx2047',     'INR',  482500),
    (a_cash,  demo_id, 'cash', 'Wallet (cash on hand)',  'INR',   38500)
  ON CONFLICT (id) DO NOTHING;
  INSERT INTO accounts (id, user_id, type, name, currency, balance_minor, credit_limit_minor, credit_used_minor) VALUES
    (a_cc, demo_id, 'credit_card', 'HDFC Regalia — xx9103', 'INR', 0, 20000000, 173380)
  ON CONFLICT (id) DO NOTHING;
  INSERT INTO accounts (id, user_id, type, name, currency, balance_minor, market_value_minor) VALUES
    (a_mf, demo_id, 'investment', 'Zerodha — Nifty 50 Index', 'INR', 0, 1824600)
  ON CONFLICT (id) DO NOTHING;
  INSERT INTO accounts (id, user_id, type, name, currency, balance_minor) VALUES
    (a_epfo, demo_id, 'epfo', 'EPFO — KA/BNG/0012345', 'INR', 2847200)
  ON CONFLICT (id) DO NOTHING;
  RAISE NOTICE 'Accounts: done';

  -- ── Goals ─────────────────────────────────────────────────────────────
  INSERT INTO goals (id, user_id, name, target_amount_minor, target_date, funding_account_id, saved_amount_minor, status, image_url) VALUES
    (g_emergency, demo_id, 'Emergency Fund (6 months)',  60000000, '2027-12-31', a_hdfc,  420000, 'active', demo_id::text || '/d3200001-0000-4000-8000-000000000001/cover.jpg'),
    (g_goa,       demo_id, 'Goa Trip — March 2027',       2500000, '2027-02-28', a_hdfc,  110000, 'active', demo_id::text || '/d3200002-0000-4000-8000-000000000002/cover.jpg'),
    (g_laptop,    demo_id, 'MacBook Pro M4',              1999000, '2027-07-01', a_hdfc,   40000, 'active', demo_id::text || '/d3200003-0000-4000-8000-000000000003/cover.jpg')
  ON CONFLICT (id) DO NOTHING;
  RAISE NOTICE 'Goals: done';

  -- ════════════════════════════════════════════════════════════════════════
  -- OCTOBER 2026 — Diwali month. Good start, then overspent on shopping.
  -- ════════════════════════════════════════════════════════════════════════
  INSERT INTO transactions (id, user_id, account_id, type, amount_minor, currency, category_id, merchant, description, occurred_at) VALUES
    -- Salary lands Oct 1
    ('d3400001-0001-0000-8000-000000000001', demo_id, a_hdfc, 'income', 10000000, 'INR', cat_income,    'TechCorp Solutions', 'October salary credit', '2026-10-01'),
    -- Rent immediately
    ('d3400001-0002-0000-8000-000000000001', demo_id, a_hdfc, 'expense',  2000000, 'INR', cat_rent,      'Prestige Whitefield',  'Rent — Flat 4B, Oct',   '2026-10-02'),
    -- Car EMI auto-debit
    ('d3400001-0030-0000-8000-000000000001', demo_id, a_hdfc, 'expense',  1028500, 'INR', cat_emi,       'HDFC Bank Auto-debit', 'Car loan EMI',           '2026-10-03'),
    -- Jio Fiber
    ('d3400001-0005-0000-8000-000000000001', demo_id, a_hdfc, 'expense',    99900, 'INR', cat_bills,     'Jio Fiber',            'Monthly broadband',      '2026-10-05'),
    -- Fill tank before long weekend
    ('d3400001-0006-0000-8000-000000000001', demo_id, a_cash, 'expense',   292500, 'INR', cat_fuel,      'HPCL — Whitefield',    'Full tank fill-up',      '2026-10-06'),
    -- Weekly groceries via BigBasket
    ('d3400001-0007-0000-8000-000000000001', demo_id, a_cc,   'expense',   234800, 'INR', cat_groceries, 'BigBasket',            NULL,                     '2026-10-07'),
    -- Office lunch
    ('d3400001-0009-0000-8000-000000000001', demo_id, a_cash, 'expense',    38500, 'INR', cat_dining,    'Chai Point',           'Office floor snacks',    '2026-10-09'),
    -- Zomato dinner
    ('d3400001-0010-0000-8000-000000000001', demo_id, a_cc,   'expense',    68900, 'INR', cat_dining,    'Zomato',               'Butter chicken + naan',  '2026-10-10'),
    -- Metro to office
    ('d3400001-0011-0000-8000-000000000001', demo_id, a_cash, 'expense',    24000, 'INR', cat_transport, 'Namma Metro',          'Weekly top-up',          '2026-10-11'),
    -- Uber late night
    ('d3400001-0012-0000-8000-000000000001', demo_id, a_cc,   'expense',    35200, 'INR', cat_transport, 'Uber',                 NULL,                     '2026-10-12'),
    -- D-Mart weekend
    ('d3400001-0014-0000-8000-000000000001', demo_id, a_cash, 'expense',   189300, 'INR', cat_groceries, 'D-Mart',               'Monthly household run',  '2026-10-14'),
    -- Netflix
    ('d3400001-0015-0000-8000-000000000001', demo_id, a_cc,   'expense',    64900, 'INR', cat_entertainment, 'Netflix',          'Monthly plan',           '2026-10-15'),
    -- Spotify
    ('d3400001-0015-0000-8000-000000000002', demo_id, a_cc,   'expense',    14900, 'INR', cat_entertainment, 'Spotify',          'Monthly plan',           '2026-10-15'),
    -- Diwali shopping starts — Flipkart sale
    ('d3400001-0017-0000-8000-000000000001', demo_id, a_cc,   'expense',   299900, 'INR', cat_shopping,  'Flipkart',             'Levi''s jeans + casual shirts (Diwali sale)', '2026-10-17'),
    -- Swiggy weekend delivery
    ('d3400001-0018-0000-8000-000000000001', demo_id, a_cc,   'expense',    84200, 'INR', cat_dining,    'Swiggy',               NULL,                     '2026-10-18'),
    -- Amazon Diwali gifting
    ('d3400001-0020-0000-8000-000000000001', demo_id, a_cc,   'expense',   549000, 'INR', cat_shopping,  'Amazon',               'Diwali gifts for family + home décor', '2026-10-20'),
    -- Vitamins
    ('d3400001-0021-0000-8000-000000000001', demo_id, a_cash, 'expense',    42400, 'INR', cat_health,    'Medplus Pharmacy',     'Monthly vitamins + supplements', '2026-10-21'),
    -- BESCOM electricity
    ('d3400001-0022-0000-8000-000000000001', demo_id, a_hdfc, 'expense',   218400, 'INR', cat_bills,     'BESCOM',               'Electricity — Oct',      '2026-10-22'),
    -- Doctor visit + meds
    ('d3400001-0022-0000-8000-000000000002', demo_id, a_cc,   'expense',    89000, 'INR', cat_health,    'Apollo Pharmacy',      'Cold meds + consultation', '2026-10-22'),
    -- Zomato again
    ('d3400001-0024-0000-8000-000000000001', demo_id, a_cc,   'expense',    56700, 'INR', cat_dining,    'Zomato',               NULL,                     '2026-10-24'),
    -- Rapido to friend's Diwali party
    ('d3400001-0025-0000-8000-000000000001', demo_id, a_cash, 'expense',    28000, 'INR', cat_transport, 'Rapido',               NULL,                     '2026-10-25'),
    -- Reliance Smart — post-Diwali restock
    ('d3400001-0026-0000-8000-000000000001', demo_id, a_cc,   'expense',   223400, 'INR', cat_groceries, 'Reliance Smart',       'Household restock',      '2026-10-26'),
    -- Barbeque Nation — birthday dinner (overage on dining)
    ('d3400001-0027-0000-8000-000000000001', demo_id, a_cc,   'expense',   168000, 'INR', cat_dining,    'Barbeque Nation',      'Rohit''s birthday dinner', '2026-10-27')
  ON CONFLICT (id) DO NOTHING;

  -- Oct transfers
  INSERT INTO transactions (id, user_id, account_id, type, amount_minor, currency, description, occurred_at)
    VALUES (t_oct_cash_a, demo_id, a_hdfc, 'transfer', 1000000, 'INR', 'Cash top-up for the month', '2026-10-03')
    ON CONFLICT (id) DO NOTHING;
  INSERT INTO transactions (id, user_id, account_id, type, amount_minor, currency, transfer_pair_id, description, occurred_at)
    VALUES (t_oct_cash_b, demo_id, a_cash, 'transfer', 1000000, 'INR', t_oct_cash_a, 'Cash top-up for the month', '2026-10-03')
    ON CONFLICT (id) DO NOTHING;
  UPDATE transactions SET transfer_pair_id = t_oct_cash_b WHERE id = t_oct_cash_a AND transfer_pair_id IS NULL;

  INSERT INTO transactions (id, user_id, account_id, type, amount_minor, currency, description, occurred_at)
    VALUES (t_oct_mf_a, demo_id, a_hdfc, 'transfer', 500000, 'INR', 'Monthly SIP — Nifty 50', '2026-10-05')
    ON CONFLICT (id) DO NOTHING;
  INSERT INTO transactions (id, user_id, account_id, type, amount_minor, currency, transfer_pair_id, description, occurred_at)
    VALUES (t_oct_mf_b, demo_id, a_mf, 'transfer', 500000, 'INR', t_oct_mf_a, 'Monthly SIP — Nifty 50', '2026-10-05')
    ON CONFLICT (id) DO NOTHING;
  UPDATE transactions SET transfer_pair_id = t_oct_mf_b WHERE id = t_oct_mf_a AND transfer_pair_id IS NULL;

  INSERT INTO transactions (id, user_id, account_id, type, amount_minor, currency, description, occurred_at)
    VALUES (t_oct_cc_a, demo_id, a_hdfc, 'transfer', 1500000, 'INR', 'CC bill payment — Sep statement', '2026-10-05')
    ON CONFLICT (id) DO NOTHING;
  INSERT INTO transactions (id, user_id, account_id, type, amount_minor, currency, transfer_pair_id, description, occurred_at)
    VALUES (t_oct_cc_b, demo_id, a_cc, 'transfer', 1500000, 'INR', t_oct_cc_a, 'CC bill payment — Sep statement', '2026-10-05')
    ON CONFLICT (id) DO NOTHING;
  UPDATE transactions SET transfer_pair_id = t_oct_cc_b WHERE id = t_oct_cc_a AND transfer_pair_id IS NULL;

  -- Oct goal contributions
  INSERT INTO transactions (id, user_id, account_id, type, amount_minor, currency, goal_id, description, occurred_at) VALUES
    ('d3400001-0029-0000-8000-000000000001', demo_id, a_hdfc, 'goal_contribution', 100000, 'INR', g_emergency, 'Emergency fund top-up', '2026-10-29'),
    ('d3400001-0029-0000-8000-000000000002', demo_id, a_hdfc, 'goal_contribution',  50000, 'INR', g_goa,       'Goa trip savings',      '2026-10-29'),
    ('d3400001-0029-0000-8000-000000000003', demo_id, a_hdfc, 'goal_contribution',  40000, 'INR', g_laptop,    'MacBook fund',          '2026-10-29')
  ON CONFLICT (id) DO NOTHING;

  RAISE NOTICE 'Oct transactions: done';

  -- ════════════════════════════════════════════════════════════════════════
  -- NOVEMBER 2026 — Realising Oct overspend. Trying to cut back but
  -- winter shopping sale is too tempting. Budget blown again.
  -- ════════════════════════════════════════════════════════════════════════
  INSERT INTO transactions (id, user_id, account_id, type, amount_minor, currency, category_id, merchant, description, occurred_at) VALUES
    ('d3400002-0001-0000-8000-000000000001', demo_id, a_hdfc, 'income', 10000000, 'INR', cat_income,    'TechCorp Solutions',  'November salary credit', '2026-11-01'),
    ('d3400002-0002-0000-8000-000000000001', demo_id, a_hdfc, 'expense', 2000000, 'INR', cat_rent,      'Prestige Whitefield', 'Rent — Flat 4B, Nov',    '2026-11-02'),
    ('d3400002-0030-0000-8000-000000000001', demo_id, a_hdfc, 'expense', 1028500, 'INR', cat_emi,       'HDFC Bank Auto-debit','Car loan EMI',            '2026-11-03'),
    ('d3400002-0005-0000-8000-000000000001', demo_id, a_hdfc, 'expense',   99900, 'INR', cat_bills,     'Jio Fiber',           'Monthly broadband',       '2026-11-05'),
    -- Zepto quick essentials
    ('d3400002-0006-0000-8000-000000000001', demo_id, a_cc,   'expense',  182400, 'INR', cat_groceries, 'Zepto',               'Weekly essentials',       '2026-11-06'),
    -- BigBasket subscription
    ('d3400002-0008-0000-8000-000000000001', demo_id, a_cc,   'expense',  314600, 'INR', cat_groceries, 'BigBasket',           NULL,                      '2026-11-08'),
    ('d3400002-0010-0000-8000-000000000001', demo_id, a_cc,   'expense',   54300, 'INR', cat_dining,    'Swiggy',              NULL,                      '2026-11-10'),
    ('d3400002-0011-0000-8000-000000000001', demo_id, a_cc,   'expense',  164000, 'INR', cat_dining,    'Barbeque Nation',     'Team lunch — Q3 close',   '2026-11-11'),
    ('d3400002-0012-0000-8000-000000000001', demo_id, a_cc,   'expense',   42000, 'INR', cat_transport, 'Uber',                NULL,                      '2026-11-12'),
    -- Namma Metro
    ('d3400002-0013-0000-8000-000000000001', demo_id, a_cash, 'expense',   24000, 'INR', cat_transport, 'Namma Metro',         'Weekly top-up',           '2026-11-13'),
    -- Netflix + Spotify
    ('d3400002-0015-0000-8000-000000000001', demo_id, a_cc,   'expense',   64900, 'INR', cat_entertainment, 'Netflix',         'Monthly plan',            '2026-11-15'),
    ('d3400002-0015-0000-8000-000000000002', demo_id, a_cc,   'expense',   14900, 'INR', cat_entertainment, 'Spotify',         'Monthly plan',            '2026-11-15'),
    -- Myntra Big Fashion festival — overspent
    ('d3400002-0014-0000-8000-000000000001', demo_id, a_cc,   'expense',  248900, 'INR', cat_shopping,  'Myntra',              'Winter jacket + formals', '2026-11-14'),
    -- Amazon gadget deal
    ('d3400002-0016-0000-8000-000000000001', demo_id, a_cc,   'expense',  384900, 'INR', cat_shopping,  'Amazon',              'Boat earbuds + desk lamp + phone case', '2026-11-16'),
    -- D-Mart household
    ('d3400002-0018-0000-8000-000000000001', demo_id, a_cash, 'expense',  178200, 'INR', cat_groceries, 'D-Mart',              NULL,                      '2026-11-18'),
    -- Fuel
    ('d3400002-0019-0000-8000-000000000001', demo_id, a_cash, 'expense',  285000, 'INR', cat_fuel,      'BPCL — Marathahalli', 'Full tank fill-up',       '2026-11-19'),
    -- Zomato
    ('d3400002-0020-0000-8000-000000000001', demo_id, a_cc,   'expense',   76400, 'INR', cat_dining,    'Zomato',              NULL,                      '2026-11-20'),
    -- BESCOM higher bill (AC usage)
    ('d3400002-0022-0000-8000-000000000001', demo_id, a_hdfc, 'expense',  243800, 'INR', cat_bills,     'BESCOM',              'Electricity — Nov (AC season)', '2026-11-22'),
    -- Apollo pharmacy
    ('d3400002-0023-0000-8000-000000000001', demo_id, a_hdfc, 'expense',  124500, 'INR', cat_health,    'Apollo Pharmacy',     'Monthly prescription refill', '2026-11-23'),
    -- Coffee + snack
    ('d3400002-0025-0000-8000-000000000001', demo_id, a_cash, 'expense',   22400, 'INR', cat_dining,    'Starbucks',           'Work from café day',      '2026-11-25'),
    -- Ola
    ('d3400002-0025-0000-8000-000000000002', demo_id, a_cash, 'expense',   31000, 'INR', cat_transport, 'Ola',                 NULL,                      '2026-11-25'),
    -- Swiggy Instamart (ran out of milk)
    ('d3400002-0027-0000-8000-000000000001', demo_id, a_cc,   'expense',   48700, 'INR', cat_groceries, 'Swiggy Instamart',    'Emergency restock — eggs, milk, bread', '2026-11-27')
  ON CONFLICT (id) DO NOTHING;

  -- Nov transfers
  INSERT INTO transactions (id, user_id, account_id, type, amount_minor, currency, description, occurred_at)
    VALUES (t_nov_cash_a, demo_id, a_hdfc, 'transfer', 800000, 'INR', 'Cash top-up', '2026-11-03')
    ON CONFLICT (id) DO NOTHING;
  INSERT INTO transactions (id, user_id, account_id, type, amount_minor, currency, transfer_pair_id, description, occurred_at)
    VALUES (t_nov_cash_b, demo_id, a_cash, 'transfer', 800000, 'INR', t_nov_cash_a, 'Cash top-up', '2026-11-03')
    ON CONFLICT (id) DO NOTHING;
  UPDATE transactions SET transfer_pair_id = t_nov_cash_b WHERE id = t_nov_cash_a AND transfer_pair_id IS NULL;

  INSERT INTO transactions (id, user_id, account_id, type, amount_minor, currency, description, occurred_at)
    VALUES (t_nov_mf_a, demo_id, a_hdfc, 'transfer', 500000, 'INR', 'Monthly SIP — Nifty 50', '2026-11-05')
    ON CONFLICT (id) DO NOTHING;
  INSERT INTO transactions (id, user_id, account_id, type, amount_minor, currency, transfer_pair_id, description, occurred_at)
    VALUES (t_nov_mf_b, demo_id, a_mf, 'transfer', 500000, 'INR', t_nov_mf_a, 'Monthly SIP — Nifty 50', '2026-11-05')
    ON CONFLICT (id) DO NOTHING;
  UPDATE transactions SET transfer_pair_id = t_nov_mf_b WHERE id = t_nov_mf_a AND transfer_pair_id IS NULL;

  INSERT INTO transactions (id, user_id, account_id, type, amount_minor, currency, description, occurred_at)
    VALUES (t_nov_cc_a, demo_id, a_hdfc, 'transfer', 1800000, 'INR', 'CC bill payment — Oct statement', '2026-11-05')
    ON CONFLICT (id) DO NOTHING;
  INSERT INTO transactions (id, user_id, account_id, type, amount_minor, currency, transfer_pair_id, description, occurred_at)
    VALUES (t_nov_cc_b, demo_id, a_cc, 'transfer', 1800000, 'INR', t_nov_cc_a, 'CC bill payment — Oct statement', '2026-11-05')
    ON CONFLICT (id) DO NOTHING;
  UPDATE transactions SET transfer_pair_id = t_nov_cc_b WHERE id = t_nov_cc_a AND transfer_pair_id IS NULL;

  -- Nov goal contributions (less this month — tight)
  INSERT INTO transactions (id, user_id, account_id, type, amount_minor, currency, goal_id, description, occurred_at) VALUES
    ('d3400002-0029-0000-8000-000000000001', demo_id, a_hdfc, 'goal_contribution', 100000, 'INR', g_emergency, 'Emergency fund top-up',   '2026-11-29'),
    ('d3400002-0029-0000-8000-000000000002', demo_id, a_hdfc, 'goal_contribution',  60000, 'INR', g_goa,       'Goa trip savings',        '2026-11-29')
  ON CONFLICT (id) DO NOTHING;

  RAISE NOTICE 'Nov transactions: done';

  -- ════════════════════════════════════════════════════════════════════════
  -- DECEMBER 2026 — Year-end. Got a small performance bonus. Bought
  -- Christmas gifts, booked Goa flights. Feeling good but aware of spend.
  -- ════════════════════════════════════════════════════════════════════════
  INSERT INTO transactions (id, user_id, account_id, type, amount_minor, currency, category_id, merchant, description, occurred_at) VALUES
    ('d3400003-0001-0000-8000-000000000001', demo_id, a_hdfc, 'income',  10000000, 'INR', cat_income,    'TechCorp Solutions',  'December salary credit',       '2026-12-01'),
    -- Performance bonus
    ('d3400003-0001-0000-8000-000000000002', demo_id, a_hdfc, 'income',   1500000, 'INR', cat_income,    'TechCorp Solutions',  'Q3 performance bonus',         '2026-12-01'),
    ('d3400003-0002-0000-8000-000000000001', demo_id, a_hdfc, 'expense',  2000000, 'INR', cat_rent,      'Prestige Whitefield', 'Rent — Flat 4B, Dec',          '2026-12-02'),
    ('d3400003-0030-0000-8000-000000000001', demo_id, a_hdfc, 'expense',  1028500, 'INR', cat_emi,       'HDFC Bank Auto-debit','Car loan EMI',                  '2026-12-03'),
    ('d3400003-0005-0000-8000-000000000001', demo_id, a_hdfc, 'expense',    99900, 'INR', cat_bills,     'Jio Fiber',           'Monthly broadband',             '2026-12-05'),
    -- BigBasket + Blinkit
    ('d3400003-0007-0000-8000-000000000001', demo_id, a_cc,   'expense',  268400, 'INR', cat_groceries, 'BigBasket',           NULL,                            '2026-12-07'),
    ('d3400003-0008-0000-8000-000000000001', demo_id, a_cc,   'expense',  142600, 'INR', cat_groceries, 'Blinkit',             'Last-minute grocery delivery',  '2026-12-08'),
    -- Zomato
    ('d3400003-0010-0000-8000-000000000001', demo_id, a_cc,   'expense',   89200, 'INR', cat_dining,    'Zomato',              NULL,                            '2026-12-10'),
    -- Metro + Uber
    ('d3400003-0012-0000-8000-000000000001', demo_id, a_cash, 'expense',   24000, 'INR', cat_transport, 'Namma Metro',         'Weekly top-up',                 '2026-12-11'),
    ('d3400003-0013-0000-8000-000000000001', demo_id, a_cc,   'expense',   65400, 'INR', cat_transport, 'Uber',                NULL,                            '2026-12-13'),
    -- Amazon year-end sale
    ('d3400003-0014-0000-8000-000000000001', demo_id, a_cc,   'expense',  424900, 'INR', cat_shopping,  'Amazon',              'Year-end sale — kitchen appliances', '2026-12-14'),
    -- Netflix + Spotify
    ('d3400003-0015-0000-8000-000000000001', demo_id, a_cc,   'expense',   64900, 'INR', cat_entertainment, 'Netflix',         'Monthly plan',                  '2026-12-15'),
    ('d3400003-0015-0000-8000-000000000002', demo_id, a_cc,   'expense',   14900, 'INR', cat_entertainment, 'Spotify',         'Monthly plan',                  '2026-12-15'),
    -- Nykaa — personal care restock
    ('d3400003-0016-0000-8000-000000000001', demo_id, a_cc,   'expense',  184200, 'INR', cat_health,    'Nykaa',               'Skincare + grooming restock',   '2026-12-16'),
    -- D-Mart
    ('d3400003-0018-0000-8000-000000000001', demo_id, a_cash, 'expense',  164700, 'INR', cat_groceries, 'D-Mart',              NULL,                            '2026-12-18'),
    -- Fuel
    ('d3400003-0019-0000-8000-000000000001', demo_id, a_cash, 'expense',  278500, 'INR', cat_fuel,      'HPCL — Whitefield',   'Full tank fill-up',             '2026-12-19'),
    -- Christmas dinner with colleagues
    ('d3400003-0020-0000-8000-000000000001', demo_id, a_cc,   'expense',  108600, 'INR', cat_dining,    'Swiggy',              'Christmas eve dinner party delivery', '2026-12-24'),
    -- Croma — bought gifts
    ('d3400003-0023-0000-8000-000000000001', demo_id, a_cc,   'expense',  324800, 'INR', cat_shopping,  'Croma',               'Smart bulbs + speaker for mom', '2026-12-23'),
    -- BESCOM
    ('d3400003-0022-0000-8000-000000000001', demo_id, a_hdfc, 'expense',  212600, 'INR', cat_bills,     'BESCOM',              'Electricity — Dec',             '2026-12-22'),
    -- Goa flights booked (travel category!)
    ('d3400003-0026-0000-8000-000000000001', demo_id, a_cc,   'expense',  797400, 'INR', cat_travel,    'IndiGo',              'BLR–GOI return flights — Mar 2027 (2 pax)', '2026-12-26'),
    -- Rapido
    ('d3400003-0028-0000-8000-000000000001', demo_id, a_cash, 'expense',   48500, 'INR', cat_transport, 'Rapido',              NULL,                            '2026-12-28')
  ON CONFLICT (id) DO NOTHING;

  -- Dec transfers
  INSERT INTO transactions (id, user_id, account_id, type, amount_minor, currency, description, occurred_at)
    VALUES (t_dec_cash_a, demo_id, a_hdfc, 'transfer', 800000, 'INR', 'Cash top-up', '2026-12-03')
    ON CONFLICT (id) DO NOTHING;
  INSERT INTO transactions (id, user_id, account_id, type, amount_minor, currency, transfer_pair_id, description, occurred_at)
    VALUES (t_dec_cash_b, demo_id, a_cash, 'transfer', 800000, 'INR', t_dec_cash_a, 'Cash top-up', '2026-12-03')
    ON CONFLICT (id) DO NOTHING;
  UPDATE transactions SET transfer_pair_id = t_dec_cash_b WHERE id = t_dec_cash_a AND transfer_pair_id IS NULL;

  INSERT INTO transactions (id, user_id, account_id, type, amount_minor, currency, description, occurred_at)
    VALUES (t_dec_mf_a, demo_id, a_hdfc, 'transfer', 500000, 'INR', 'Monthly SIP — Nifty 50', '2026-12-05')
    ON CONFLICT (id) DO NOTHING;
  INSERT INTO transactions (id, user_id, account_id, type, amount_minor, currency, transfer_pair_id, description, occurred_at)
    VALUES (t_dec_mf_b, demo_id, a_mf, 'transfer', 500000, 'INR', t_dec_mf_a, 'Monthly SIP — Nifty 50', '2026-12-05')
    ON CONFLICT (id) DO NOTHING;
  UPDATE transactions SET transfer_pair_id = t_dec_mf_b WHERE id = t_dec_mf_a AND transfer_pair_id IS NULL;

  INSERT INTO transactions (id, user_id, account_id, type, amount_minor, currency, description, occurred_at)
    VALUES (t_dec_cc_a, demo_id, a_hdfc, 'transfer', 1500000, 'INR', 'CC bill payment — Nov statement', '2026-12-05')
    ON CONFLICT (id) DO NOTHING;
  INSERT INTO transactions (id, user_id, account_id, type, amount_minor, currency, transfer_pair_id, description, occurred_at)
    VALUES (t_dec_cc_b, demo_id, a_cc, 'transfer', 1500000, 'INR', t_dec_cc_a, 'CC bill payment — Nov statement', '2026-12-05')
    ON CONFLICT (id) DO NOTHING;
  UPDATE transactions SET transfer_pair_id = t_dec_cc_b WHERE id = t_dec_cc_a AND transfer_pair_id IS NULL;

  -- Dec goal contributions (bonus month — boost all goals)
  INSERT INTO transactions (id, user_id, account_id, type, amount_minor, currency, goal_id, description, occurred_at) VALUES
    ('d3400003-0029-0000-8000-000000000001', demo_id, a_hdfc, 'goal_contribution', 200000, 'INR', g_emergency, 'Emergency fund — bonus top-up', '2026-12-29'),
    ('d3400003-0029-0000-8000-000000000002', demo_id, a_hdfc, 'goal_contribution', 110000, 'INR', g_goa,       'Goa trip fund',                 '2026-12-29'),
    ('d3400003-0029-0000-8000-000000000003', demo_id, a_hdfc, 'goal_contribution',  40000, 'INR', g_laptop,    'MacBook fund',                  '2026-12-29')
  ON CONFLICT (id) DO NOTHING;

  RAISE NOTICE 'Dec transactions: done';

  -- ── Budgets (realistic — shopping busts budget in Oct and Dec) ─────────
  INSERT INTO budgets (id, user_id, category_id, period_start, period_end, amount_minor) VALUES
    -- October
    ('d3500001-0000-4000-8000-000000000001', demo_id, cat_groceries,     '2026-10-01', '2026-10-31',  600000),
    ('d3500002-0000-4000-8000-000000000001', demo_id, cat_dining,        '2026-10-01', '2026-10-31',  400000),
    ('d3500003-0000-4000-8000-000000000001', demo_id, cat_transport,     '2026-10-01', '2026-10-31',  200000),
    ('d3500004-0000-4000-8000-000000000001', demo_id, cat_shopping,      '2026-10-01', '2026-10-31',  500000), -- busted (Diwali: ₹10,718)
    ('d3500005-0000-4000-8000-000000000001', demo_id, cat_bills,         '2026-10-01', '2026-10-31',  400000),
    ('d3500006-0000-4000-8000-000000000001', demo_id, cat_entertainment, '2026-10-01', '2026-10-31',  150000),
    ('d3500007-0000-4000-8000-000000000001', demo_id, cat_health,        '2026-10-01', '2026-10-31',  150000),
    -- November
    ('d3500008-0000-4000-8000-000000000001', demo_id, cat_groceries,     '2026-11-01', '2026-11-30',  600000),
    ('d3500009-0000-4000-8000-000000000001', demo_id, cat_dining,        '2026-11-01', '2026-11-30',  350000),
    ('d3500010-0000-4000-8000-000000000001', demo_id, cat_transport,     '2026-11-01', '2026-11-30',  200000),
    ('d3500011-0000-4000-8000-000000000001', demo_id, cat_shopping,      '2026-11-01', '2026-11-30',  300000), -- busted (₹6,338)
    ('d3500012-0000-4000-8000-000000000001', demo_id, cat_bills,         '2026-11-01', '2026-11-30',  400000),
    ('d3500013-0000-4000-8000-000000000001', demo_id, cat_entertainment, '2026-11-01', '2026-11-30',  150000),
    ('d3500014-0000-4000-8000-000000000001', demo_id, cat_health,        '2026-11-01', '2026-11-30',  150000),
    -- December
    ('d3500015-0000-4000-8000-000000000001', demo_id, cat_groceries,     '2026-12-01', '2026-12-31',  600000),
    ('d3500016-0000-4000-8000-000000000001', demo_id, cat_dining,        '2026-12-01', '2026-12-31',  350000),
    ('d3500017-0000-4000-8000-000000000001', demo_id, cat_transport,     '2026-12-01', '2026-12-31',  200000),
    ('d3500018-0000-4000-8000-000000000001', demo_id, cat_shopping,      '2026-12-01', '2026-12-31',  400000), -- busted (₹7,497)
    ('d3500019-0000-4000-8000-000000000001', demo_id, cat_bills,         '2026-12-01', '2026-12-31',  400000),
    ('d3500020-0000-4000-8000-000000000001', demo_id, cat_entertainment, '2026-12-01', '2026-12-31',  150000),
    ('d3500021-0000-4000-8000-000000000001', demo_id, cat_health,        '2026-12-01', '2026-12-31',  200000)
  ON CONFLICT (id) DO NOTHING;
  RAISE NOTICE 'Budgets: done';

  -- ── Planned commitments ───────────────────────────────────────────────
  INSERT INTO planned_commitments
    (id, user_id, name, category_id, amount_minor, amount_is_estimate, currency, payment_frequency, next_payment_date, status, tenure_type)
  VALUES
    (c_jio,     demo_id, 'Jio Fiber',          cat_bills,          99900,  false, 'INR', 'monthly',   '2027-01-05', 'active', 'none'),
    (c_netflix, demo_id, 'Netflix',            cat_entertainment,  64900,  false, 'INR', 'monthly',   '2027-01-15', 'active', 'none'),
    (c_spotify, demo_id, 'Spotify',            cat_entertainment,  14900,  false, 'INR', 'monthly',   '2027-01-15', 'active', 'none'),
    (c_bescom,  demo_id, 'BESCOM Electricity', cat_bills,         225000,  true,  'INR', 'monthly',   '2027-01-22', 'active', 'none'),
    (c_lic,     demo_id, 'LIC Jeevan Anand',   cat_bills,         856500,  false, 'INR', 'quarterly', '2027-01-10', 'active', 'none')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO planned_commitment_occurrences
    (id, commitment_id, user_id, due_date, amount_minor, reserved_minor, status)
  VALUES
    ('d3650001-0010-4000-8000-000000000001', c_jio,     demo_id, '2026-10-05',  99900,  99900, 'paid'),
    ('d3650001-0011-4000-8000-000000000001', c_jio,     demo_id, '2026-11-05',  99900,  99900, 'paid'),
    ('d3650001-0012-4000-8000-000000000001', c_jio,     demo_id, '2026-12-05',  99900,  99900, 'paid'),
    ('d3650001-0001-4000-8000-000000000001', c_jio,     demo_id, '2027-01-05',  99900,      0, 'upcoming'),
    ('d3650002-0010-4000-8000-000000000001', c_netflix, demo_id, '2026-10-15',  64900,  64900, 'paid'),
    ('d3650002-0011-4000-8000-000000000001', c_netflix, demo_id, '2026-11-15',  64900,  64900, 'paid'),
    ('d3650002-0012-4000-8000-000000000001', c_netflix, demo_id, '2026-12-15',  64900,  64900, 'paid'),
    ('d3650002-0001-4000-8000-000000000001', c_netflix, demo_id, '2027-01-15',  64900,      0, 'upcoming'),
    ('d3650003-0010-4000-8000-000000000001', c_spotify, demo_id, '2026-10-15',  14900,  14900, 'paid'),
    ('d3650003-0011-4000-8000-000000000001', c_spotify, demo_id, '2026-11-15',  14900,  14900, 'paid'),
    ('d3650003-0012-4000-8000-000000000001', c_spotify, demo_id, '2026-12-15',  14900,  14900, 'paid'),
    ('d3650003-0001-4000-8000-000000000001', c_spotify, demo_id, '2027-01-15',  14900,      0, 'upcoming'),
    ('d3650004-0010-4000-8000-000000000001', c_bescom,  demo_id, '2026-10-22', 218400, 218400, 'paid'),
    ('d3650004-0011-4000-8000-000000000001', c_bescom,  demo_id, '2026-11-22', 243800, 243800, 'paid'),
    ('d3650004-0012-4000-8000-000000000001', c_bescom,  demo_id, '2026-12-22', 212600, 212600, 'paid'),
    ('d3650004-0001-4000-8000-000000000001', c_bescom,  demo_id, '2027-01-22', 225000,      0, 'upcoming'),
    ('d3650005-0001-4000-8000-000000000001', c_lic,     demo_id, '2027-01-10', 856500,      0, 'upcoming')
  ON CONFLICT (id) DO NOTHING;
  RAISE NOTICE 'Commitments: done';

  -- ── CC obligations ────────────────────────────────────────────────────
  INSERT INTO credit_card_payment_obligations
    (id, user_id, account_id, statement_date, period_start, period_end, statement_balance_minor, paid_minor, status, due_date)
  VALUES
    ('d3700cc1-0010-4000-8000-000000000001', demo_id, a_cc, '2026-10-31', '2026-10-01', '2026-10-31', 1946900, 1946900, 'paid',    '2026-11-20'),
    ('d3700cc1-0011-4000-8000-000000000001', demo_id, a_cc, '2026-11-30', '2026-11-01', '2026-11-30', 1437900, 1437900, 'paid',    '2026-12-20'),
    ('d3700cc1-0012-4000-8000-000000000001', demo_id, a_cc, '2026-12-24', '2026-12-01', '2026-12-24', 2173380,       0, 'unpaid',  '2027-01-20')
  ON CONFLICT (id) DO NOTHING;
  RAISE NOTICE 'CC obligations: done';

  -- ── Vehicle ───────────────────────────────────────────────────────────
  INSERT INTO vehicles
    (id, user_id, name, vehicle_type, make, model, variant, manufacturing_year, registration_number, fuel_type, transmission, odometer_unit, fuel_unit, status, photo_storage_path)
  VALUES
    (v_honda, demo_id, 'Honda City ZX', 'car', 'Honda', 'City', 'ZX CVT Petrol', 2023, 'KA03MJ4821', 'petrol', 'automatic', 'km', 'litre', 'active',
     demo_id::text || '/d3800001-0000-4000-8000-000000000001/photo.jpg')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO vehicle_fuel_entries
    (id, user_id, vehicle_id, occurred_at, odometer, fuel_quantity_ml, total_cost_minor, fuel_type, is_full_tank)
  VALUES
    ('d3900001-0001-4000-8000-000000000001', demo_id, v_honda, '2026-10-06 18:45:00+05:30', 1824800, 31400, 285740, 'petrol', true),
    ('d3900001-0002-4000-8000-000000000001', demo_id, v_honda, '2026-10-22 08:10:00+05:30', 1832100, 29800, 271180, 'petrol', true),
    ('d3900001-0003-4000-8000-000000000001', demo_id, v_honda, '2026-11-07 19:00:00+05:30', 1839400, 30200, 274820, 'petrol', true),
    ('d3900001-0004-4000-8000-000000000001', demo_id, v_honda, '2026-11-23 10:30:00+05:30', 1846700, 28700, 261170, 'petrol', true),
    ('d3900001-0005-4000-8000-000000000001', demo_id, v_honda, '2026-12-05 17:50:00+05:30', 1854100, 31900, 290290, 'petrol', true),
    ('d3900001-0006-4000-8000-000000000001', demo_id, v_honda, '2026-12-21 09:15:00+05:30', 1861400, 29600, 269360, 'petrol', true)
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO vehicle_documents
    (id, user_id, vehicle_id, document_type, title, issue_date, expiry_date, status)
  VALUES
    ('d4000001-0001-4000-8000-000000000001', demo_id, v_honda, 'insurance', 'HDFC Ergo Car Insurance FY2026-27', '2026-04-01', '2027-03-31', 'active'),
    ('d4000001-0002-4000-8000-000000000001', demo_id, v_honda, 'puc',       'PUC Certificate',                   '2026-10-18', '2026-12-17', 'expired'),
    ('d4000001-0003-4000-8000-000000000001', demo_id, v_honda, 'rc',        'Registration Certificate',          '2023-06-15', '2038-06-14', 'active')
  ON CONFLICT (id) DO NOTHING;
  RAISE NOTICE 'Vehicle: done';

  -- ── Financial plan ────────────────────────────────────────────────────
  INSERT INTO financial_plans
    (id, user_id, name, status, base_currency, start_date, end_date, original_budget_minor, current_budget_minor, cover_image_url)
  VALUES
    (fp_goa, demo_id, 'Goa Trip — March 2027', 'active', 'INR', '2027-03-13', '2027-03-17', 2500000, 2500000,
     demo_id::text || '/d4100001-0000-4000-8000-000000000001/cover.jpg')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO financial_plan_items
    (id, plan_id, user_id, name, category_id, estimated_amount_minor, estimated_currency, status)
  VALUES
    ('d4200001-0001-4000-8000-000000000001', fp_goa, demo_id, 'IndiGo BLR–GOI return (2 pax)', cat_travel,    797400, 'INR', 'booked'),
    ('d4200001-0002-4000-8000-000000000001', fp_goa, demo_id, 'Airbnb villa (4 nights)',        cat_travel,    960000, 'INR', 'planned'),
    ('d4200001-0003-4000-8000-000000000001', fp_goa, demo_id, 'Food & nightlife',               cat_dining,    500000, 'INR', 'planned'),
    ('d4200001-0004-4000-8000-000000000001', fp_goa, demo_id, 'Scooter rental (4 days)',        cat_transport, 160000, 'INR', 'planned'),
    ('d4200001-0005-4000-8000-000000000001', fp_goa, demo_id, 'Water sports + activities',      cat_travel,    320000, 'INR', 'planned')
  ON CONFLICT (id) DO NOTHING;
  RAISE NOTICE 'Financial plan: done';

  -- ── Loan ──────────────────────────────────────────────────────────────
  INSERT INTO loans
    (id, user_id, name, lender_name, loan_type, principal_minor, interest_rate_pct, currency,
     start_date, end_date, repayment_frequency, installment_amount_minor, next_payment_date,
     payment_account_id, outstanding_minor, status)
  VALUES
    ('d4300001-0000-4000-8000-000000000001', demo_id, 'Honda City Car Loan', 'HDFC Bank', 'car',
     77000000, 8.75, 'INR', '2023-06-01', '2028-05-31', 'monthly', 1028500,
     '2027-01-03', a_hdfc, 48560000, 'active')
  ON CONFLICT (id) DO NOTHING;
  RAISE NOTICE 'Loan: done';

  -- ── EPFO ──────────────────────────────────────────────────────────────
  INSERT INTO epfo_employments
    (id, user_id, account_id, employer_name, member_id, start_date, end_date, is_active, source)
  VALUES
    (e_emp, demo_id, a_epfo, 'TechCorp Solutions Pvt Ltd', 'KA/BNG/0012345/001', '2022-07-18', NULL, true, 'manual')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO epfo_ledger_entries
    (id, user_id, created_by, account_id, employment_id, entry_type, amount_minor, currency, occurred_at, description)
  VALUES
    ('d4500001-0000-4000-8000-000000000001', demo_id, demo_id, a_epfo, e_emp, 'interest',                 2340000, 'INR', '2026-03-31 00:00:00+05:30', 'Annual PF interest @ 8.25% — FY 2025-26'),
    ('d4500001-0010-4000-8000-000000000001', demo_id, demo_id, a_epfo, e_emp, 'employee_contribution',    480000, 'INR', '2026-10-31 00:00:00+05:30', 'Employee PF contribution — Oct 2026'),
    ('d4500001-0010-4000-8000-000000000002', demo_id, demo_id, a_epfo, e_emp, 'employer_epf_contribution', 366000, 'INR', '2026-10-31 00:00:00+05:30', 'Employer EPF contribution — Oct 2026'),
    ('d4500001-0011-4000-8000-000000000001', demo_id, demo_id, a_epfo, e_emp, 'employee_contribution',    480000, 'INR', '2026-11-30 00:00:00+05:30', 'Employee PF contribution — Nov 2026'),
    ('d4500001-0011-4000-8000-000000000002', demo_id, demo_id, a_epfo, e_emp, 'employer_epf_contribution', 366000, 'INR', '2026-11-30 00:00:00+05:30', 'Employer EPF contribution — Nov 2026'),
    ('d4500001-0012-4000-8000-000000000001', demo_id, demo_id, a_epfo, e_emp, 'employee_contribution',    480000, 'INR', '2026-12-31 00:00:00+05:30', 'Employee PF contribution — Dec 2026'),
    ('d4500001-0012-4000-8000-000000000002', demo_id, demo_id, a_epfo, e_emp, 'employer_epf_contribution', 366000, 'INR', '2026-12-31 00:00:00+05:30', 'Employer EPF contribution — Dec 2026')
  ON CONFLICT (id) DO NOTHING;
  RAISE NOTICE 'EPFO: done';

  -- ── Notifications (tell a story) ──────────────────────────────────────
  INSERT INTO notifications (id, user_id, type, payload, read_at, created_at) VALUES
    ('d4600001-0001-4000-8000-000000000001', demo_id, 'salary_received',
      '{"amount_minor":10000000,"currency":"INR","merchant":"TechCorp Solutions"}'::jsonb,
      '2026-10-01 10:12:00+05:30', '2026-10-01 09:31:00+05:30'),
    ('d4600001-0002-4000-8000-000000000001', demo_id, 'budget_warning',
      '{"category":"Shopping","percent":88,"budget_minor":500000,"spent_minor":440000}'::jsonb,
      NULL, '2026-10-18 20:00:00+05:30'),
    ('d4600001-0003-4000-8000-000000000001', demo_id, 'budget_exceeded',
      '{"category":"Shopping","budget_minor":500000,"spent_minor":1071900}'::jsonb,
      '2026-10-21 08:00:00+05:30', '2026-10-20 21:04:00+05:30'),
    ('d4600001-0004-4000-8000-000000000001', demo_id, 'goal_milestone',
      '{"goal_name":"Emergency Fund (6 months)","amount_minor":100000,"total_saved_minor":420000}'::jsonb,
      '2026-10-30 09:00:00+05:30', '2026-10-29 20:01:00+05:30'),
    ('d4600001-0005-4000-8000-000000000001', demo_id, 'salary_received',
      '{"amount_minor":10000000,"currency":"INR","merchant":"TechCorp Solutions"}'::jsonb,
      '2026-11-01 09:50:00+05:30', '2026-11-01 09:30:00+05:30'),
    ('d4600001-0006-4000-8000-000000000001', demo_id, 'budget_exceeded',
      '{"category":"Shopping","budget_minor":300000,"spent_minor":633800}'::jsonb,
      NULL, '2026-11-16 19:30:00+05:30'),
    ('d4600001-0007-4000-8000-000000000001', demo_id, 'credit_card_due',
      '{"account_name":"HDFC Regalia — xx9103","amount_minor":1946900,"due_date":"2026-11-20"}'::jsonb,
      '2026-11-14 10:00:00+05:30', '2026-11-13 09:00:00+05:30'),
    ('d4600001-0008-4000-8000-000000000001', demo_id, 'salary_received',
      '{"amount_minor":11500000,"currency":"INR","merchant":"TechCorp Solutions","note":"Includes Q3 bonus"}'::jsonb,
      '2026-12-01 10:04:00+05:30', '2026-12-01 09:31:00+05:30'),
    ('d4600001-0009-4000-8000-000000000001', demo_id, 'bill_reminder',
      '{"commitment_name":"LIC Jeevan Anand","amount_minor":856500,"due_date":"2027-01-10","days_until":17}'::jsonb,
      NULL, '2026-12-24 09:00:00+05:30'),
    ('d4600001-0010-4000-8000-000000000001', demo_id, 'credit_card_due',
      '{"account_name":"HDFC Regalia — xx9103","amount_minor":2173380,"due_date":"2027-01-20"}'::jsonb,
      NULL, '2026-12-27 09:00:00+05:30')
  ON CONFLICT (id) DO NOTHING;
  RAISE NOTICE 'Notifications: done';

  RAISE NOTICE '✅ Personalised seed complete — %', demo_id;
END $$;
