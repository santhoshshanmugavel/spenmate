-- Demo account seeder — idempotent, runs as postgres (bypasses RLS)
-- Target: 4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e (demospencare@putsbox.com)
-- Safe to re-run: all inserts use ON CONFLICT DO NOTHING

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM profiles WHERE user_id = '4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e') THEN
    RAISE EXCEPTION 'Demo profile not found — aborting';
  END IF;
  RAISE NOTICE 'Demo account verified';
END $$;

-- ── 1. ACCOUNTS ────────────────────────────────────────────────────────────
INSERT INTO public.accounts (id, user_id, type, name, currency, balance_minor, credit_limit_minor, credit_used_minor, market_value_minor)
VALUES
  ('d3100001-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','bank',        'HDFC Savings',       'INR', 18500000, NULL,     NULL,     NULL),
  ('d3100002-0000-4000-8000-000000000002','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','bank',        'Kotak Savings',      'INR',  2000000, NULL,     NULL,     NULL),
  ('d3100003-0000-4000-8000-000000000003','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','cash',        'Cash Wallet',        'INR',   500000, NULL,     NULL,     NULL),
  ('d3100004-0000-4000-8000-000000000004','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','credit_card', 'HDFC Regalia CC',    'INR',        0, 20000000, 1200000,  NULL),
  ('d3100005-0000-4000-8000-000000000005','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','investment',  'Zerodha Mutual Fund','INR',        0, NULL,     NULL,     10000000)
ON CONFLICT (id) DO NOTHING;

-- ── 2. GOALS ───────────────────────────────────────────────────────────────
INSERT INTO public.goals (id, user_id, name, target_amount_minor, target_date, funding_account_id, saved_amount_minor, status)
VALUES
  ('d3200001-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','Emergency Fund', 10000000,'2027-12-31','d3100001-0000-4000-8000-000000000001', 900000,'active'),
  ('d3200002-0000-4000-8000-000000000002','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','Goa Trip 2027',  2500000,'2027-03-15','d3100001-0000-4000-8000-000000000001', 600000,'active'),
  ('d3200003-0000-4000-8000-000000000003','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','New Laptop',     8000000,'2027-06-30','d3100001-0000-4000-8000-000000000001',1500000,'active')
ON CONFLICT (id) DO NOTHING;

-- ── 3. TRANSACTIONS — insert all with transfer_pair_id = NULL first ────────
-- (self-referential FK is not deferrable; we patch cross-refs in step 4)

-- OCTOBER
INSERT INTO public.transactions (id, user_id, account_id, type, amount_minor, currency, category_id, merchant, description, occurred_at, goal_id)
VALUES
-- Income
('d3400001-0001-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100001-0000-4000-8000-000000000001','income',   10000000,'INR','e941b014-5ae3-43fd-b065-8026b4e6d2ad','EMPLOYER',       'October Salary',  '2026-10-01',NULL),
-- Rent
('d3400001-0002-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100001-0000-4000-8000-000000000001','expense',   2000000,'INR','a8c0b5ed-f919-4624-bca4-0ef0d0f90bd8','House Rent',     'Monthly rent',    '2026-10-02',NULL),
-- Transfer HDFC → Cash (Oct) — both legs, no pair ref yet
('d3400001-0003-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100001-0000-4000-8000-000000000001','transfer',   800000,'INR',NULL,NULL,NULL,'2026-10-03',NULL),
('d3400001-0003-4000-8000-000000000002','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100003-0000-4000-8000-000000000003','transfer',   800000,'INR',NULL,NULL,NULL,'2026-10-03',NULL),
-- Transfer HDFC → MF SIP (Oct)
('d3400001-0003-4000-8000-000000000003','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100001-0000-4000-8000-000000000001','transfer',   500000,'INR',NULL,NULL,NULL,'2026-10-03',NULL),
('d3400001-0003-4000-8000-000000000004','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100005-0000-4000-8000-000000000005','transfer',   500000,'INR',NULL,NULL,NULL,'2026-10-03',NULL),
-- Jio Fiber
('d3400001-0005-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100001-0000-4000-8000-000000000001','expense',     99900,'INR','4ff04360-eccd-4bf5-996f-69c105715f26','Jio Fiber',      'Broadband bill',  '2026-10-05',NULL),
-- BigBasket (CC)
('d3400001-0007-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100004-0000-4000-8000-000000000004','expense',    280000,'INR','ad502cc7-5fd8-4a6d-ab5f-1e3c6199f313','BigBasket',      NULL,              '2026-10-07',NULL),
-- Zomato
('d3400001-0010-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100004-0000-4000-8000-000000000004','expense',     68000,'INR','54542f16-5752-4869-b643-a997e622379a','Zomato',         NULL,              '2026-10-10',NULL),
-- Uber
('d3400001-0012-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100004-0000-4000-8000-000000000004','expense',     35000,'INR','02e6b8a9-f08b-4e19-85c7-6a6a5c3a3f6e','Uber',           NULL,              '2026-10-12',NULL),
-- D-Mart (Cash)
('d3400001-0014-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100003-0000-4000-8000-000000000003','expense',    150000,'INR','ad502cc7-5fd8-4a6d-ab5f-1e3c6199f313','D-Mart',         NULL,              '2026-10-14',NULL),
-- Netflix (CC)
('d3400001-0015-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100004-0000-4000-8000-000000000004','expense',     64900,'INR','0bef9e71-747e-4f6a-ae53-ceeddfcd6787','Netflix',        'Monthly subscription','2026-10-15',NULL),
-- Spotify (CC)
('d3400001-0015-4000-8000-000000000002','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100004-0000-4000-8000-000000000004','expense',     14900,'INR','0bef9e71-747e-4f6a-ae53-ceeddfcd6787','Spotify',        'Monthly subscription','2026-10-15',NULL),
-- Swiggy
('d3400001-0018-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100004-0000-4000-8000-000000000004','expense',     82000,'INR','54542f16-5752-4869-b643-a997e622379a','Swiggy',         NULL,              '2026-10-18',NULL),
-- Amazon (CC)
('d3400001-0020-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100004-0000-4000-8000-000000000004','expense',    320000,'INR','412fcb6c-0f67-4127-a1a8-8309ec42e2ba','Amazon',         'Household items', '2026-10-20',NULL),
-- Apollo Pharmacy
('d3400001-0022-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100001-0000-4000-8000-000000000001','expense',     85000,'INR','3c272c50-4071-47f4-8ff3-d23d7183dfb0','Apollo Pharmacy',NULL,              '2026-10-22',NULL),
-- BESCOM electricity
('d3400001-0022-4000-8000-000000000002','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100001-0000-4000-8000-000000000001','expense',    220000,'INR','4ff04360-eccd-4bf5-996f-69c105715f26','BESCOM',         'Electricity bill','2026-10-22',NULL),
-- Ola (Cash)
('d3400001-0025-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100003-0000-4000-8000-000000000003','expense',     28000,'INR','02e6b8a9-f08b-4e19-85c7-6a6a5c3a3f6e','Ola',            NULL,              '2026-10-25',NULL),
-- CCD Snacks (Cash)
('d3400001-0025-4000-8000-000000000002','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100003-0000-4000-8000-000000000003','expense',     15000,'INR','1141bea4-62b7-4641-8a90-0d91cc08078b','CCD',            NULL,              '2026-10-25',NULL),
-- CC payment HDFC → CC (Oct)
('d3400001-0028-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100001-0000-4000-8000-000000000001','transfer',  1500000,'INR',NULL,NULL,NULL,'2026-10-28',NULL),
('d3400001-0028-4000-8000-000000000002','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100004-0000-4000-8000-000000000004','transfer',  1500000,'INR',NULL,NULL,NULL,'2026-10-28',NULL),
-- Goal contributions (Oct)
('d3400001-0029-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100001-0000-4000-8000-000000000001','goal_contribution',300000,'INR',NULL,NULL,NULL,'2026-10-29','d3200001-0000-4000-8000-000000000001'),
('d3400001-0029-4000-8000-000000000002','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100001-0000-4000-8000-000000000001','goal_contribution',200000,'INR',NULL,NULL,NULL,'2026-10-29','d3200002-0000-4000-8000-000000000002'),
('d3400001-0029-4000-8000-000000000003','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100001-0000-4000-8000-000000000001','goal_contribution',500000,'INR',NULL,NULL,NULL,'2026-10-29','d3200003-0000-4000-8000-000000000003')
ON CONFLICT (id) DO NOTHING;

-- NOVEMBER
INSERT INTO public.transactions (id, user_id, account_id, type, amount_minor, currency, category_id, merchant, description, occurred_at, goal_id)
VALUES
('d3400002-0001-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100001-0000-4000-8000-000000000001','income',   10000000,'INR','e941b014-5ae3-43fd-b065-8026b4e6d2ad','EMPLOYER',       'November Salary', '2026-11-01',NULL),
('d3400002-0002-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100001-0000-4000-8000-000000000001','expense',   2000000,'INR','a8c0b5ed-f919-4624-bca4-0ef0d0f90bd8','House Rent',     'Monthly rent',    '2026-11-02',NULL),
('d3400002-0003-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100001-0000-4000-8000-000000000001','transfer',   700000,'INR',NULL,NULL,NULL,'2026-11-03',NULL),
('d3400002-0003-4000-8000-000000000002','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100003-0000-4000-8000-000000000003','transfer',   700000,'INR',NULL,NULL,NULL,'2026-11-03',NULL),
('d3400002-0003-4000-8000-000000000003','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100001-0000-4000-8000-000000000001','transfer',   500000,'INR',NULL,NULL,NULL,'2026-11-03',NULL),
('d3400002-0003-4000-8000-000000000004','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100005-0000-4000-8000-000000000005','transfer',   500000,'INR',NULL,NULL,NULL,'2026-11-03',NULL),
('d3400002-0005-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100001-0000-4000-8000-000000000001','expense',     99900,'INR','4ff04360-eccd-4bf5-996f-69c105715f26','Jio Fiber',      'Broadband bill',  '2026-11-05',NULL),
('d3400002-0008-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100004-0000-4000-8000-000000000004','expense',    310000,'INR','ad502cc7-5fd8-4a6d-ab5f-1e3c6199f313','BigBasket',      NULL,              '2026-11-08',NULL),
('d3400002-0010-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100004-0000-4000-8000-000000000004','expense',     54000,'INR','54542f16-5752-4869-b643-a997e622379a','Swiggy',         NULL,              '2026-11-10',NULL),
('d3400002-0012-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100004-0000-4000-8000-000000000004','expense',     42000,'INR','02e6b8a9-f08b-4e19-85c7-6a6a5c3a3f6e','Uber',           NULL,              '2026-11-12',NULL),
('d3400002-0014-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100004-0000-4000-8000-000000000004','expense',    250000,'INR','412fcb6c-0f67-4127-a1a8-8309ec42e2ba','Myntra',         'Clothes',         '2026-11-14',NULL),
('d3400002-0015-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100004-0000-4000-8000-000000000004','expense',     64900,'INR','0bef9e71-747e-4f6a-ae53-ceeddfcd6787','Netflix',        'Monthly subscription','2026-11-15',NULL),
('d3400002-0015-4000-8000-000000000002','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100004-0000-4000-8000-000000000004','expense',     14900,'INR','0bef9e71-747e-4f6a-ae53-ceeddfcd6787','Spotify',        'Monthly subscription','2026-11-15',NULL),
('d3400002-0018-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100003-0000-4000-8000-000000000003','expense',    180000,'INR','ad502cc7-5fd8-4a6d-ab5f-1e3c6199f313','D-Mart',         NULL,              '2026-11-18',NULL),
('d3400002-0020-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100004-0000-4000-8000-000000000004','expense',     76000,'INR','54542f16-5752-4869-b643-a997e622379a','Zomato',         NULL,              '2026-11-20',NULL),
('d3400002-0022-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100001-0000-4000-8000-000000000001','expense',    198000,'INR','4ff04360-eccd-4bf5-996f-69c105715f26','BESCOM',         'Electricity bill','2026-11-22',NULL),
('d3400002-0023-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100001-0000-4000-8000-000000000001','expense',    120000,'INR','3c272c50-4071-47f4-8ff3-d23d7183dfb0','Apollo Pharmacy',NULL,              '2026-11-23',NULL),
('d3400002-0025-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100003-0000-4000-8000-000000000003','expense',     22000,'INR','1141bea4-62b7-4641-8a90-0d91cc08078b','Starbucks',      NULL,              '2026-11-25',NULL),
('d3400002-0025-4000-8000-000000000002','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100003-0000-4000-8000-000000000003','expense',     31000,'INR','02e6b8a9-f08b-4e19-85c7-6a6a5c3a3f6e','Ola',            NULL,              '2026-11-25',NULL),
-- CC payment Nov
('d3400002-0028-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100001-0000-4000-8000-000000000001','transfer',  1500000,'INR',NULL,NULL,NULL,'2026-11-28',NULL),
('d3400002-0028-4000-8000-000000000002','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100004-0000-4000-8000-000000000004','transfer',  1500000,'INR',NULL,NULL,NULL,'2026-11-28',NULL),
-- Goal contributions (Nov)
('d3400002-0029-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100001-0000-4000-8000-000000000001','goal_contribution',300000,'INR',NULL,NULL,NULL,'2026-11-29','d3200001-0000-4000-8000-000000000001'),
('d3400002-0029-4000-8000-000000000002','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100001-0000-4000-8000-000000000001','goal_contribution',200000,'INR',NULL,NULL,NULL,'2026-11-29','d3200002-0000-4000-8000-000000000002'),
('d3400002-0029-4000-8000-000000000003','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100001-0000-4000-8000-000000000001','goal_contribution',500000,'INR',NULL,NULL,NULL,'2026-11-29','d3200003-0000-4000-8000-000000000003')
ON CONFLICT (id) DO NOTHING;

-- DECEMBER
INSERT INTO public.transactions (id, user_id, account_id, type, amount_minor, currency, category_id, merchant, description, occurred_at, goal_id)
VALUES
('d3400003-0001-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100001-0000-4000-8000-000000000001','income',   10000000,'INR','e941b014-5ae3-43fd-b065-8026b4e6d2ad','EMPLOYER',       'December Salary', '2026-12-01',NULL),
('d3400003-0002-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100001-0000-4000-8000-000000000001','expense',   2000000,'INR','a8c0b5ed-f919-4624-bca4-0ef0d0f90bd8','House Rent',     'Monthly rent',    '2026-12-02',NULL),
-- Transfer HDFC → Cash (Dec)
('d3400003-0003-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100001-0000-4000-8000-000000000001','transfer',   500000,'INR',NULL,NULL,NULL,'2026-12-03',NULL),
('d3400003-0003-4000-8000-000000000002','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100003-0000-4000-8000-000000000003','transfer',   500000,'INR',NULL,NULL,NULL,'2026-12-03',NULL),
-- Transfer HDFC → MF SIP (Dec)
('d3400003-0003-4000-8000-000000000003','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100001-0000-4000-8000-000000000001','transfer',   500000,'INR',NULL,NULL,NULL,'2026-12-03',NULL),
('d3400003-0003-4000-8000-000000000004','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100005-0000-4000-8000-000000000005','transfer',   500000,'INR',NULL,NULL,NULL,'2026-12-03',NULL),
('d3400003-0005-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100001-0000-4000-8000-000000000001','expense',     99900,'INR','4ff04360-eccd-4bf5-996f-69c105715f26','Jio Fiber',      'Broadband bill',  '2026-12-05',NULL),
('d3400003-0007-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100004-0000-4000-8000-000000000004','expense',    260000,'INR','ad502cc7-5fd8-4a6d-ab5f-1e3c6199f313','BigBasket',      NULL,              '2026-12-07',NULL),
('d3400003-0010-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100004-0000-4000-8000-000000000004','expense',     89000,'INR','54542f16-5752-4869-b643-a997e622379a','Zomato',         NULL,              '2026-12-10',NULL),
('d3400003-0012-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100003-0000-4000-8000-000000000003','expense',     24000,'INR','02e6b8a9-f08b-4e19-85c7-6a6a5c3a3f6e','Namma Metro',    NULL,              '2026-12-12',NULL),
('d3400003-0014-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100004-0000-4000-8000-000000000004','expense',    420000,'INR','412fcb6c-0f67-4127-a1a8-8309ec42e2ba','Amazon',         'Year-end sale',   '2026-12-14',NULL),
('d3400003-0015-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100004-0000-4000-8000-000000000004','expense',     64900,'INR','0bef9e71-747e-4f6a-ae53-ceeddfcd6787','Netflix',        'Monthly subscription','2026-12-15',NULL),
('d3400003-0015-4000-8000-000000000002','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100004-0000-4000-8000-000000000004','expense',     14900,'INR','0bef9e71-747e-4f6a-ae53-ceeddfcd6787','Spotify',        'Monthly subscription','2026-12-15',NULL),
('d3400003-0018-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100003-0000-4000-8000-000000000003','expense',    160000,'INR','ad502cc7-5fd8-4a6d-ab5f-1e3c6199f313','D-Mart',         NULL,              '2026-12-18',NULL),
('d3400003-0020-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100004-0000-4000-8000-000000000004','expense',    110000,'INR','54542f16-5752-4869-b643-a997e622379a','Swiggy',         NULL,              '2026-12-20',NULL),
('d3400003-0022-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100001-0000-4000-8000-000000000001','expense',    210000,'INR','4ff04360-eccd-4bf5-996f-69c105715f26','BESCOM',         'Electricity bill','2026-12-22',NULL),
-- Goal contributions (Dec)
('d3400003-0024-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100001-0000-4000-8000-000000000001','goal_contribution',300000,'INR',NULL,NULL,NULL,'2026-12-24','d3200001-0000-4000-8000-000000000001'),
('d3400003-0024-4000-8000-000000000002','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100001-0000-4000-8000-000000000001','goal_contribution',200000,'INR',NULL,NULL,NULL,'2026-12-24','d3200002-0000-4000-8000-000000000002'),
('d3400003-0024-4000-8000-000000000003','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','d3100001-0000-4000-8000-000000000001','goal_contribution',500000,'INR',NULL,NULL,NULL,'2026-12-24','d3200003-0000-4000-8000-000000000003')
ON CONFLICT (id) DO NOTHING;

-- ── 4. PATCH TRANSFER PAIR CROSS-REFERENCES ────────────────────────────────
-- Each transfer leg points to the OTHER leg's id. Skip if already set.

-- Oct: HDFC → Cash
UPDATE public.transactions SET transfer_pair_id = 'd3400001-0003-4000-8000-000000000002' WHERE id = 'd3400001-0003-4000-8000-000000000001' AND transfer_pair_id IS NULL;
UPDATE public.transactions SET transfer_pair_id = 'd3400001-0003-4000-8000-000000000001' WHERE id = 'd3400001-0003-4000-8000-000000000002' AND transfer_pair_id IS NULL;
-- Oct: HDFC → MF
UPDATE public.transactions SET transfer_pair_id = 'd3400001-0003-4000-8000-000000000004' WHERE id = 'd3400001-0003-4000-8000-000000000003' AND transfer_pair_id IS NULL;
UPDATE public.transactions SET transfer_pair_id = 'd3400001-0003-4000-8000-000000000003' WHERE id = 'd3400001-0003-4000-8000-000000000004' AND transfer_pair_id IS NULL;
-- Oct: CC payment
UPDATE public.transactions SET transfer_pair_id = 'd3400001-0028-4000-8000-000000000002' WHERE id = 'd3400001-0028-4000-8000-000000000001' AND transfer_pair_id IS NULL;
UPDATE public.transactions SET transfer_pair_id = 'd3400001-0028-4000-8000-000000000001' WHERE id = 'd3400001-0028-4000-8000-000000000002' AND transfer_pair_id IS NULL;

-- Nov: HDFC → Cash
UPDATE public.transactions SET transfer_pair_id = 'd3400002-0003-4000-8000-000000000002' WHERE id = 'd3400002-0003-4000-8000-000000000001' AND transfer_pair_id IS NULL;
UPDATE public.transactions SET transfer_pair_id = 'd3400002-0003-4000-8000-000000000001' WHERE id = 'd3400002-0003-4000-8000-000000000002' AND transfer_pair_id IS NULL;
-- Nov: HDFC → MF
UPDATE public.transactions SET transfer_pair_id = 'd3400002-0003-4000-8000-000000000004' WHERE id = 'd3400002-0003-4000-8000-000000000003' AND transfer_pair_id IS NULL;
UPDATE public.transactions SET transfer_pair_id = 'd3400002-0003-4000-8000-000000000003' WHERE id = 'd3400002-0003-4000-8000-000000000004' AND transfer_pair_id IS NULL;
-- Nov: CC payment
UPDATE public.transactions SET transfer_pair_id = 'd3400002-0028-4000-8000-000000000002' WHERE id = 'd3400002-0028-4000-8000-000000000001' AND transfer_pair_id IS NULL;
UPDATE public.transactions SET transfer_pair_id = 'd3400002-0028-4000-8000-000000000001' WHERE id = 'd3400002-0028-4000-8000-000000000002' AND transfer_pair_id IS NULL;

-- Dec: HDFC → Cash
UPDATE public.transactions SET transfer_pair_id = 'd3400003-0003-4000-8000-000000000002' WHERE id = 'd3400003-0003-4000-8000-000000000001' AND transfer_pair_id IS NULL;
UPDATE public.transactions SET transfer_pair_id = 'd3400003-0003-4000-8000-000000000001' WHERE id = 'd3400003-0003-4000-8000-000000000002' AND transfer_pair_id IS NULL;
-- Dec: HDFC → MF
UPDATE public.transactions SET transfer_pair_id = 'd3400003-0003-4000-8000-000000000004' WHERE id = 'd3400003-0003-4000-8000-000000000003' AND transfer_pair_id IS NULL;
UPDATE public.transactions SET transfer_pair_id = 'd3400003-0003-4000-8000-000000000003' WHERE id = 'd3400003-0003-4000-8000-000000000004' AND transfer_pair_id IS NULL;

-- ── 5. BUDGETS ─────────────────────────────────────────────────────────────
INSERT INTO public.budgets (id, user_id, category_id, period_start, period_end, amount_minor)
VALUES
-- October
('d3500001-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','ad502cc7-5fd8-4a6d-ab5f-1e3c6199f313','2026-10-01','2026-10-31',500000),
('d3500002-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','54542f16-5752-4869-b643-a997e622379a','2026-10-01','2026-10-31',400000),
('d3500003-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','02e6b8a9-f08b-4e19-85c7-6a6a5c3a3f6e','2026-10-01','2026-10-31',300000),
('d3500004-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','412fcb6c-0f67-4127-a1a8-8309ec42e2ba','2026-10-01','2026-10-31',500000),
('d3500005-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','4ff04360-eccd-4bf5-996f-69c105715f26','2026-10-01','2026-10-31',400000),
('d3500006-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','0bef9e71-747e-4f6a-ae53-ceeddfcd6787','2026-10-01','2026-10-31',200000),
-- November
('d3500007-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','ad502cc7-5fd8-4a6d-ab5f-1e3c6199f313','2026-11-01','2026-11-30',500000),
('d3500008-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','54542f16-5752-4869-b643-a997e622379a','2026-11-01','2026-11-30',400000),
('d3500009-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','02e6b8a9-f08b-4e19-85c7-6a6a5c3a3f6e','2026-11-01','2026-11-30',300000),
('d3500010-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','412fcb6c-0f67-4127-a1a8-8309ec42e2ba','2026-11-01','2026-11-30',500000),
('d3500011-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','4ff04360-eccd-4bf5-996f-69c105715f26','2026-11-01','2026-11-30',400000),
('d3500012-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','0bef9e71-747e-4f6a-ae53-ceeddfcd6787','2026-11-01','2026-11-30',200000),
-- December
('d3500013-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','ad502cc7-5fd8-4a6d-ab5f-1e3c6199f313','2026-12-01','2026-12-31',500000),
('d3500014-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','54542f16-5752-4869-b643-a997e622379a','2026-12-01','2026-12-31',400000),
('d3500015-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','02e6b8a9-f08b-4e19-85c7-6a6a5c3a3f6e','2026-12-01','2026-12-31',300000),
('d3500016-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','412fcb6c-0f67-4127-a1a8-8309ec42e2ba','2026-12-01','2026-12-31',500000),
('d3500017-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','4ff04360-eccd-4bf5-996f-69c105715f26','2026-12-01','2026-12-31',400000),
('d3500018-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','0bef9e71-747e-4f6a-ae53-ceeddfcd6787','2026-12-01','2026-12-31',200000)
ON CONFLICT (id) DO NOTHING;

-- ── 6. PLANNED COMMITMENTS ─────────────────────────────────────────────────
INSERT INTO public.planned_commitments (id, user_id, name, category_id, amount_minor, amount_is_estimate, currency, payment_frequency, next_payment_date, status, tenure_type)
VALUES
('d3600001-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','Jio Fiber',          '4ff04360-eccd-4bf5-996f-69c105715f26', 99900,false,'INR','monthly',  '2027-01-05','active','none'),
('d3600002-0000-4000-8000-000000000002','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','Netflix',            '0bef9e71-747e-4f6a-ae53-ceeddfcd6787', 64900,false,'INR','monthly',  '2027-01-15','active','none'),
('d3600003-0000-4000-8000-000000000003','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','Spotify',            '0bef9e71-747e-4f6a-ae53-ceeddfcd6787', 14900,false,'INR','monthly',  '2027-01-15','active','none'),
('d3600004-0000-4000-8000-000000000004','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','BESCOM Electricity', '4ff04360-eccd-4bf5-996f-69c105715f26',220000,true, 'INR','monthly',  '2027-01-22','active','none'),
('d3600005-0000-4000-8000-000000000005','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','LIC Premium',        'a8c0b5ed-f919-4624-bca4-0ef0d0f90bd8',850000,false,'INR','quarterly', '2027-01-15','active','none')
ON CONFLICT (id) DO NOTHING;

-- ── 7. VEHICLE ─────────────────────────────────────────────────────────────
INSERT INTO public.vehicles (id, user_id, name, vehicle_type, make, model, variant, manufacturing_year, registration_number, fuel_type, transmission, odometer_unit, fuel_unit, status)
VALUES
('d3700001-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','Honda City','car','Honda','City','ZX CVT',2023,'KA01AB1234','petrol','automatic','km','litre','active')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.vehicle_fuel_entries (id, vehicle_id, user_id, occurred_at, odometer, fuel_quantity_ml, total_cost_minor, is_full_tank)
VALUES
('d3800001-0001-4000-8000-000000000001','d3700001-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','2026-10-05',182500,32000,291200,true),
('d3800001-0002-4000-8000-000000000001','d3700001-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','2026-10-19',183100,28000,254800,true),
('d3800001-0003-4000-8000-000000000001','d3700001-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','2026-11-03',183750,30000,273000,true),
('d3800001-0004-4000-8000-000000000001','d3700001-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','2026-11-18',184400,29000,263900,true),
('d3800001-0005-4000-8000-000000000001','d3700001-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','2026-12-02',185050,31000,282100,true),
('d3800001-0006-4000-8000-000000000001','d3700001-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','2026-12-17',185700,28000,254800,true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.vehicle_documents (id, vehicle_id, user_id, title, document_type, issue_date, expiry_date, status)
VALUES
('d3900001-0001-4000-8000-000000000001','d3700001-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','Car Insurance 2026-27','insurance','2026-04-01','2027-03-31','active'),
('d3900001-0002-4000-8000-000000000001','d3700001-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','PUC Certificate','puc','2026-10-15','2026-12-14','expired')
ON CONFLICT (id) DO NOTHING;

-- ── 8. FINANCIAL PLAN ──────────────────────────────────────────────────────
INSERT INTO public.financial_plans (id, user_id, name, base_currency, status, start_date, end_date, original_budget_minor, current_budget_minor)
VALUES
('d4000001-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','Goa Trip 2027','INR','active','2027-03-10','2027-03-15',2500000,2500000)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.financial_plan_items (id, plan_id, user_id, name, category_id, estimated_amount_minor, estimated_currency, status)
VALUES
('d4100001-0001-4000-8000-000000000001','d4000001-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','Flights (round trip)','d678ebb7-ab06-4eca-a723-1785a9675d9a',800000,'INR','planned'),
('d4100001-0002-4000-8000-000000000001','d4000001-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','Hotel (5 nights)',    'd678ebb7-ab06-4eca-a723-1785a9675d9a',1000000,'INR','planned'),
('d4100001-0003-4000-8000-000000000001','d4000001-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','Food & Activities',   '54542f16-5752-4869-b643-a997e622379a',500000,'INR','planned'),
('d4100001-0004-4000-8000-000000000001','d4000001-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','Local Transport',     '02e6b8a9-f08b-4e19-85c7-6a6a5c3a3f6e',200000,'INR','planned')
ON CONFLICT (id) DO NOTHING;

-- ── 9. LOAN ────────────────────────────────────────────────────────────────
INSERT INTO public.loans (id, user_id, name, lender_name, loan_type, principal_minor, interest_rate_pct, currency, start_date, end_date, repayment_frequency, installment_amount_minor, next_payment_date, payment_account_id, outstanding_minor, status)
VALUES
('d4200001-0000-4000-8000-000000000001','4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e','Honda City Car Loan','HDFC Bank','car',50000000,8.5,'INR','2023-04-01','2028-03-31','monthly',1028500,'2027-01-01','d3100001-0000-4000-8000-000000000001',28500000,'active')
ON CONFLICT (id) DO NOTHING;

-- ── 10. PROFILE TIMEZONE ───────────────────────────────────────────────────
UPDATE public.profiles
SET timezone = 'Asia/Kolkata'
WHERE user_id = '4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e'
  AND (timezone IS NULL OR timezone = '');

-- ── VERIFY ─────────────────────────────────────────────────────────────────
SELECT tbl, cnt FROM (
  SELECT 'accounts'          AS tbl, COUNT(*) AS cnt FROM accounts           WHERE user_id='4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e' UNION ALL
  SELECT 'transactions',              COUNT(*)        FROM transactions         WHERE user_id='4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e' UNION ALL
  SELECT 'goals',                     COUNT(*)        FROM goals                WHERE user_id='4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e' UNION ALL
  SELECT 'budgets',                   COUNT(*)        FROM budgets              WHERE user_id='4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e' AND deleted_at IS NULL UNION ALL
  SELECT 'planned_commitments',       COUNT(*)        FROM planned_commitments  WHERE user_id='4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e' UNION ALL
  SELECT 'vehicles',                  COUNT(*)        FROM vehicles             WHERE user_id='4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e' UNION ALL
  SELECT 'vehicle_fuel_entries',      COUNT(*)        FROM vehicle_fuel_entries WHERE user_id='4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e' UNION ALL
  SELECT 'vehicle_documents',         COUNT(*)        FROM vehicle_documents    WHERE user_id='4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e' UNION ALL
  SELECT 'financial_plans',           COUNT(*)        FROM financial_plans      WHERE user_id='4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e' UNION ALL
  SELECT 'financial_plan_items',      COUNT(*)        FROM financial_plan_items WHERE user_id='4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e' UNION ALL
  SELECT 'loans',                     COUNT(*)        FROM loans                WHERE user_id='4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e'
) sub ORDER BY tbl;
