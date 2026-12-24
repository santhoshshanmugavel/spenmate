-- Demo account module seed — spenmate@putsbox.com
-- Requires base seed (seed-demo.sql) already applied.
-- Covers: Spensa AI, notifications, security, goal plans,
--   EPFO profiles, financial plan links, vehicle detail,
--   bills, import, smart save, transaction items, Gmail candidates, merchants.
-- Idempotent — safe to run multiple times.

DO $$
DECLARE
  demo_id UUID;

  -- ── Existing account / goal / commitment / vehicle / plan / EPFO IDs ──
  a_hdfc  UUID := 'd3100001-0000-4000-8000-000000000001';
  a_kotak UUID := 'd3100002-0000-4000-8000-000000000002';
  a_cash  UUID := 'd3100003-0000-4000-8000-000000000003';
  a_cc    UUID := 'd3100004-0000-4000-8000-000000000004';
  a_mf    UUID := 'd3100005-0000-4000-8000-000000000005';
  a_epfo  UUID := 'd3100006-0000-4000-8000-000000000006';

  g_emergency UUID := 'd3200001-0000-4000-8000-000000000001';
  g_goa       UUID := 'd3200002-0000-4000-8000-000000000002';
  g_laptop    UUID := 'd3200003-0000-4000-8000-000000000003';

  c_jio     UUID := 'd3600001-0000-4000-8000-000000000001';
  c_netflix UUID := 'd3600002-0000-4000-8000-000000000002';
  c_spotify UUID := 'd3600003-0000-4000-8000-000000000003';
  c_bescom  UUID := 'd3600004-0000-4000-8000-000000000004';

  v_honda UUID := 'd3800001-0000-4000-8000-000000000001';
  fp_goa  UUID := 'd4100001-0000-4000-8000-000000000001';
  e_emp   UUID := 'd4400001-0000-4000-8000-000000000001';

  -- ── Custom category IDs (created in base seed) ─────────────────────────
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

  -- ── New entity IDs ─────────────────────────────────────────────────────
  -- Spensa conversations
  conv_oct   UUID := 'd5100001-0000-4000-8000-000000000001';
  conv_goa   UUID := 'd5100002-0000-4000-8000-000000000002';
  conv_bonus UUID := 'd5100003-0000-4000-8000-000000000003';

  -- Notification deliveries (mirror existing notif IDs with d5200xxx)
  -- Goal contribution plans
  gcp_emergency UUID := 'd5300001-0000-4000-8000-000000000001';
  gcp_goa       UUID := 'd5300002-0000-4000-8000-000000000002';
  gcp_laptop    UUID := 'd5300003-0000-4000-8000-000000000003';

  -- EPFO contribution profiles
  ecp_emp_epf UUID := 'd5400001-0000-4000-8000-000000000001';
  ecp_er_epf  UUID := 'd5400002-0000-4000-8000-000000000002';
  ecp_er_eps  UUID := 'd5400003-0000-4000-8000-000000000003';

  -- EPFO withdrawal plan
  ewp_home UUID := 'd5500001-0000-4000-8000-000000000001';

  -- Financial plan links
  fpa_hdfc UUID := 'd5600001-0000-4000-8000-000000000001';
  fpg_goa  UUID := 'd5600002-0000-4000-8000-000000000002';

  -- Vehicle expenses
  ve_oct_toll  UUID := 'd5700001-0000-4000-8000-000000000001';
  ve_nov_park  UUID := 'd5700002-0000-4000-8000-000000000002';
  ve_dec_toll  UUID := 'd5700003-0000-4000-8000-000000000003';
  ve_dec_park  UUID := 'd5700004-0000-4000-8000-000000000004';

  -- Vehicle maintenance records
  vm_oct_service UUID := 'd5800001-0000-4000-8000-000000000001';
  vm_apr_service UUID := 'd5800002-0000-4000-8000-000000000002';

  -- Vehicle reminders
  vr_service   UUID := 'd5900001-0000-4000-8000-000000000001';
  vr_puc       UUID := 'd5900002-0000-4000-8000-000000000002';
  vr_insurance UUID := 'd5900003-0000-4000-8000-000000000003';

  -- Bill definitions
  bd_jio     UUID := 'd6000001-0000-4000-8000-000000000001';
  bd_netflix UUID := 'd6000002-0000-4000-8000-000000000002';
  bd_spotify UUID := 'd6000003-0000-4000-8000-000000000003';
  bd_bescom  UUID := 'd6000004-0000-4000-8000-000000000004';

  -- Bill predictions
  bp_jio     UUID := 'd6100001-0000-4000-8000-000000000001';
  bp_netflix UUID := 'd6100002-0000-4000-8000-000000000002';
  bp_spotify UUID := 'd6100003-0000-4000-8000-000000000003';
  bp_bescom  UUID := 'd6100004-0000-4000-8000-000000000004';

  -- Import
  ib_sep UUID := 'd6200001-0000-4000-8000-000000000001';

  -- Smart save
  ss_config UUID := 'd6400001-0000-4000-8000-000000000001';
  ss_cfgacc UUID := 'd6410001-0000-4000-8000-000000000001';
  ss_pool   UUID := 'd6420001-0000-4000-8000-000000000001';
  ssa_1     UUID := 'd6430001-0000-4000-8000-000000000001';
  ssa_2     UUID := 'd6430002-0000-4000-8000-000000000002';
  ssa_3     UUID := 'd6430003-0000-4000-8000-000000000003';

  -- Merchants
  m_zomato     UUID := 'd6700001-0000-4000-8000-000000000001';
  m_bigbasket  UUID := 'd6700002-0000-4000-8000-000000000002';
  m_amazon     UUID := 'd6700003-0000-4000-8000-000000000003';
  m_netflix    UUID := 'd6700004-0000-4000-8000-000000000004';
  m_uber       UUID := 'd6700005-0000-4000-8000-000000000005';
  m_swiggy     UUID := 'd6700006-0000-4000-8000-000000000006';
  m_indigo     UUID := 'd6700007-0000-4000-8000-000000000007';

BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);

  SELECT id INTO demo_id FROM auth.users WHERE email = 'spenmate@putsbox.com';
  IF demo_id IS NULL THEN RAISE EXCEPTION 'spenmate@putsbox.com not found'; END IF;
  PERFORM set_config('request.jwt.claim.sub', demo_id::text, true);
  RAISE NOTICE 'Account resolved: %', demo_id;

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
  -- 1. MERCHANTS
  -- ═══════════════════════════════════════════════════════════════════════
  INSERT INTO merchants (id, canonical_name, normalized_name, entity_type, aliases, website_domain, verification_status, identity_source) VALUES
    (m_zomato,    'Zomato',         'zomato',         'business', ARRAY['Zomato Online', 'Zomato India'], 'zomato.com',    'curated', 'seed'),
    (m_bigbasket, 'BigBasket',      'bigbasket',      'business', ARRAY['BB Now'],                        'bigbasket.com', 'curated', 'seed'),
    (m_amazon,    'Amazon',         'amazon',         'business', ARRAY['Amazon.in', 'Amazon India'],     'amazon.in',     'curated', 'seed'),
    (m_netflix,   'Netflix',        'netflix',        'business', ARRAY[]::text[],                        'netflix.com',   'curated', 'seed'),
    (m_uber,      'Uber',           'uber',           'business', ARRAY['Uber Cabs'],                     'uber.com',      'curated', 'seed'),
    (m_swiggy,    'Swiggy',         'swiggy',         'business', ARRAY['Swiggy Instamart'],              'swiggy.com',    'curated', 'seed'),
    (m_indigo,    'IndiGo Airlines','indigo',         'business', ARRAY['IndiGo', '6E'],                  'goindigo.in',   'curated', 'seed')
  ON CONFLICT DO NOTHING;
  RAISE NOTICE 'Merchants: done';

  -- ═══════════════════════════════════════════════════════════════════════
  -- 2. SPENSA AI CONVERSATIONS
  -- ═══════════════════════════════════════════════════════════════════════
  INSERT INTO ai_conversations (id, user_id, title, created_at, updated_at) VALUES
    (conv_oct,   demo_id, 'Why did I overspend in October?',          '2026-11-01 20:14:00+05:30', '2026-11-01 20:28:00+05:30'),
    (conv_goa,   demo_id, 'Help me plan my Goa trip budget',          '2026-11-15 21:30:00+05:30', '2026-11-15 21:52:00+05:30'),
    (conv_bonus, demo_id, 'What should I do with my December bonus?', '2026-12-02 19:05:00+05:30', '2026-12-02 19:22:00+05:30')
  ON CONFLICT (id) DO NOTHING;

  -- Conversation 1 — October overspend analysis
  INSERT INTO ai_messages (id, conversation_id, role, content, created_at) VALUES
    ('d5110001-0001-4000-8000-000000000001', conv_oct, 'user',
      '{"type":"text","text":"My shopping budget was ₹5,000 this month but I spent almost double. Can you tell me what happened?"}'::jsonb,
      '2026-11-01 20:14:22+05:30'),
    ('d5110001-0002-4000-8000-000000000001', conv_oct, 'assistant',
      '{"type":"text","text":"Looking at October, your shopping spend was ₹10,719 against a ₹5,000 budget — 214% over. The main culprits were three big purchases: Amazon ₹5,490 (Diwali gifts for family + home décor on Oct 20), Flipkart ₹2,999 (Levi''s jeans + casual shirts on Oct 17), and Reliance Smart ₹2,234 (household restock on Oct 26). The Diwali season clearly pulled you over. The good news: groceries (₹6,470) and dining (₹4,383) were within budget."}'::jsonb,
      '2026-11-01 20:14:38+05:30'),
    ('d5110001-0003-4000-8000-000000000001', conv_oct, 'user',
      '{"type":"text","text":"Is this trend continuing in November?"}'::jsonb,
      '2026-11-01 20:16:00+05:30'),
    ('d5110001-0004-4000-8000-000000000001', conv_oct, 'assistant',
      '{"type":"text","text":"November is shaping up similarly — shopping is already ₹6,338 with Myntra (₹2,489) and Amazon (₹3,849) deals pulling you in. You''re 211% over your November ₹3,000 shopping budget. If you can skip any further non-essential purchases this month, you''d save roughly ₹3,300–₹5,000. Want me to flag a few upcoming bills so you can plan the cash flow?"}'::jsonb,
      '2026-11-01 20:16:14+05:30'),
    ('d5110001-0005-4000-8000-000000000001', conv_oct, 'user',
      '{"type":"text","text":"Yes, show me upcoming bills"}'::jsonb,
      '2026-11-01 20:17:00+05:30'),
    ('d5110001-0006-4000-8000-000000000001', conv_oct, 'assistant',
      '{"type":"text","text":"Here are your upcoming commitments this month:\n• Nov 5 — Jio Fiber ₹999\n• Nov 15 — Netflix ₹649, Spotify ₹149\n• Nov 22 — BESCOM electricity ~₹2,250 (estimated)\n\nPlus your car loan EMI hits Nov 3 (₹10,285). Total committed: ~₹14,332. With your salary of ₹1,00,000 and rent ₹20,000 already paid, you have about ₹44,000 left after commitments — enough to clear the CC bill comfortably."}'::jsonb,
      '2026-11-01 20:17:18+05:30')
  ON CONFLICT (id) DO NOTHING;

  -- Conversation 2 — Goa trip planning
  INSERT INTO ai_messages (id, conversation_id, role, content, created_at) VALUES
    ('d5120001-0001-4000-8000-000000000001', conv_goa, 'user',
      '{"type":"text","text":"I want to go to Goa in March 2027 with my partner for 4-5 nights. Help me put together a realistic budget."}'::jsonb,
      '2026-11-15 21:30:12+05:30'),
    ('d5120001-0002-4000-8000-000000000001', conv_goa, 'assistant',
      '{"type":"text","text":"Great choice for March — shoulder season, good weather without peak prices. Here''s a realistic budget for 2 people, 4 nights:\n\n• Flights (BLR↔GOI return, 2 pax): ₹7,000–₹9,000 if booked now\n• Airbnb/hotel (North Goa, 4 nights): ₹8,000–₹12,000\n• Food & drinks: ₹4,000–₹6,000 (mix of shacks + restaurants)\n• Scooter rental (4 days): ₹1,200–₹1,600\n• Water sports + activities: ₹2,500–₹4,000\n• Misc (tips, souvenirs, petrol): ₹1,000–₹1,500\n\nTotal range: ₹23,700–₹34,100. I''d budget ₹25,000 as a comfortable target. You''ve saved ₹1,100 so far — ₹13,900 more needed in 3.5 months (≈₹4,000/month)."}'::jsonb,
      '2026-11-15 21:30:45+05:30'),
    ('d5120001-0003-4000-8000-000000000001', conv_goa, 'user',
      '{"type":"text","text":"I already have a Goa goal in the app. Can you check how I''m tracking?"}'::jsonb,
      '2026-11-15 21:34:00+05:30'),
    ('d5120001-0004-4000-8000-000000000001', conv_goa, 'assistant',
      '{"type":"text","text":"Your Goa Trip goal is set for ₹25,000 target by Feb 28, 2027. You have ₹1,100 saved (4.4%). At your current pace of ₹550/month you''d reach ₹2,860 by then — well short. To hit the target comfortably, increase contributions to ₹4,000/month starting now. That''s very doable from your December bonus."}'::jsonb,
      '2026-11-15 21:34:22+05:30'),
    ('d5120001-0005-4000-8000-000000000001', conv_goa, 'user',
      '{"type":"text","text":"Okay, remind me to book flights by December. What''s the best time to book?"}'::jsonb,
      '2026-11-15 21:36:00+05:30'),
    ('d5120001-0006-4000-8000-000000000001', conv_goa, 'assistant',
      '{"type":"text","text":"For March flights from Bangalore, prices are usually lowest 6–8 weeks out (early January) but decent deals appear in December too — especially mid-December before the Christmas surge. I''d aim to book between Dec 10–20 for best value. IndiGo and SpiceJet typically have the cheapest BLR–GOI fares."}'::jsonb,
      '2026-11-15 21:36:18+05:30')
  ON CONFLICT (id) DO NOTHING;

  -- Conversation 3 — Bonus investment
  INSERT INTO ai_messages (id, conversation_id, role, content, created_at) VALUES
    ('d5130001-0001-4000-8000-000000000001', conv_bonus, 'user',
      '{"type":"text","text":"I got a ₹15,000 bonus today. What should I do with it?"}'::jsonb,
      '2026-12-02 19:05:30+05:30'),
    ('d5130001-0002-4000-8000-000000000001', conv_bonus, 'assistant',
      '{"type":"text","text":"Congrats on the bonus! Here''s a simple prioritized split based on your current picture:\n\n1. Emergency fund top-up → ₹4,000 (you have ₹4,200 saved against a ₹6L target — this is your most important gap)\n2. Goa trip goal → ₹4,000 (flights are cheapest if booked this month)\n3. MacBook goal → ₹2,000 (₹400 saved — consistent small top-ups matter)\n4. Keep in HDFC for CC bill → ₹5,000 (your December CC statement will be ~₹21,000 — staying liquid helps)\n\nAlternatively, if you''re comfortable with your CC payment: put ₹8,000 in emergency fund and ₹7,000 split across goals."}'::jsonb,
      '2026-12-02 19:05:52+05:30'),
    ('d5130001-0003-4000-8000-000000000001', conv_bonus, 'user',
      '{"type":"text","text":"Should I invest any of it in mutual funds or just top up the existing Zerodha account?"}'::jsonb,
      '2026-12-02 19:08:00+05:30'),
    ('d5130001-0004-4000-8000-000000000001', conv_bonus, 'assistant',
      '{"type":"text","text":"Your Zerodha Nifty 50 Index fund is already a solid long-term choice — adding to it is perfectly fine. However, with your emergency fund at only ₹4,200 (target ₹60,000), I''d prioritize that first. Rule of thumb: build 3–6 months of expenses in liquid savings before aggressively investing. Once emergency fund is healthy, your monthly SIP + any surplus are both great for the index fund."}'::jsonb,
      '2026-12-02 19:08:20+05:30')
  ON CONFLICT (id) DO NOTHING;
  RAISE NOTICE 'Spensa AI: done';

  -- ═══════════════════════════════════════════════════════════════════════
  -- 3. NOTIFICATION PREFERENCES
  -- ═══════════════════════════════════════════════════════════════════════
  -- Global in-app: all events on
  INSERT INTO notification_preferences (id, user_id, event_type, channel, enabled) VALUES
    ('d5200001-0001-4000-8000-000000000001', demo_id, NULL,              'in_app', true),
    ('d5200001-0002-4000-8000-000000000001', demo_id, NULL,              'email',  false),
    ('d5200001-0003-4000-8000-000000000001', demo_id, 'budget_exceeded', 'in_app', true),
    ('d5200001-0004-4000-8000-000000000001', demo_id, 'budget_warning',  'in_app', true),
    ('d5200001-0005-4000-8000-000000000001', demo_id, 'salary_received', 'in_app', true),
    ('d5200001-0006-4000-8000-000000000001', demo_id, 'bill_reminder',   'in_app', true),
    ('d5200001-0007-4000-8000-000000000001', demo_id, 'goal_milestone',  'in_app', true),
    ('d5200001-0008-4000-8000-000000000001', demo_id, 'credit_card_due', 'in_app', true),
    ('d5200001-0009-4000-8000-000000000001', demo_id, 'daily_summary',   'in_app', true),
    ('d5200001-0010-4000-8000-000000000001', demo_id, 'daily_summary',   'email',  false)
  ON CONFLICT (id) DO NOTHING;

  -- ═══════════════════════════════════════════════════════════════════════
  -- 4. NOTIFICATION DELIVERIES (in_app delivered for existing notifications)
  -- ═══════════════════════════════════════════════════════════════════════
  INSERT INTO notification_deliveries (id, notification_id, channel, status, delivered_at, attempted_at) VALUES
    ('d5210001-0001-4000-8000-000000000001', 'd4600001-0001-4000-8000-000000000001', 'in_app', 'delivered', '2026-10-01 09:31:00+05:30', '2026-10-01 09:31:00+05:30'),
    ('d5210001-0002-4000-8000-000000000001', 'd4600001-0002-4000-8000-000000000001', 'in_app', 'delivered', '2026-10-18 20:00:00+05:30', '2026-10-18 20:00:00+05:30'),
    ('d5210001-0003-4000-8000-000000000001', 'd4600001-0003-4000-8000-000000000001', 'in_app', 'delivered', '2026-10-20 21:04:00+05:30', '2026-10-20 21:04:00+05:30'),
    ('d5210001-0004-4000-8000-000000000001', 'd4600001-0004-4000-8000-000000000001', 'in_app', 'delivered', '2026-10-29 20:01:00+05:30', '2026-10-29 20:01:00+05:30'),
    ('d5210001-0005-4000-8000-000000000001', 'd4600001-0005-4000-8000-000000000001', 'in_app', 'delivered', '2026-11-01 09:30:00+05:30', '2026-11-01 09:30:00+05:30'),
    ('d5210001-0006-4000-8000-000000000001', 'd4600001-0006-4000-8000-000000000001', 'in_app', 'delivered', '2026-11-16 19:30:00+05:30', '2026-11-16 19:30:00+05:30'),
    ('d5210001-0007-4000-8000-000000000001', 'd4600001-0007-4000-8000-000000000001', 'in_app', 'delivered', '2026-11-13 09:00:00+05:30', '2026-11-13 09:00:00+05:30'),
    ('d5210001-0008-4000-8000-000000000001', 'd4600001-0008-4000-8000-000000000001', 'in_app', 'delivered', '2026-12-01 09:31:00+05:30', '2026-12-01 09:31:00+05:30'),
    ('d5210001-0009-4000-8000-000000000001', 'd4600001-0009-4000-8000-000000000001', 'in_app', 'delivered', '2026-12-24 09:00:00+05:30', '2026-12-24 09:00:00+05:30'),
    ('d5210001-0010-4000-8000-000000000001', 'd4600001-0010-4000-8000-000000000001', 'in_app', 'delivered', '2026-12-27 09:00:00+05:30', '2026-12-27 09:00:00+05:30')
  ON CONFLICT (id) DO NOTHING;
  RAISE NOTICE 'Notifications preferences + deliveries: done';

  -- ═══════════════════════════════════════════════════════════════════════
  -- 5. SECURITY SETTINGS
  -- ═══════════════════════════════════════════════════════════════════════
  INSERT INTO security_settings (user_id, two_factor_enabled, pin_lock_enabled)
    VALUES (demo_id, false, false)
    ON CONFLICT (user_id) DO NOTHING;
  RAISE NOTICE 'Security settings: done';

  -- ═══════════════════════════════════════════════════════════════════════
  -- 6. GOAL CONTRIBUTION PLANS (auto-contribution schedules)
  -- ═══════════════════════════════════════════════════════════════════════
  INSERT INTO goal_contribution_plans
    (id, goal_id, user_id, frequency, amount_minor, anchor_day, timezone, start_date, status)
  VALUES
    (gcp_emergency, g_emergency, demo_id, 'monthly', 100000, 29, 'Asia/Kolkata', '2026-10-29', 'active'),
    (gcp_goa,       g_goa,       demo_id, 'monthly',  50000, 29, 'Asia/Kolkata', '2026-10-29', 'active'),
    (gcp_laptop,    g_laptop,    demo_id, 'monthly',  40000, 29, 'Asia/Kolkata', '2026-10-29', 'active')
  ON CONFLICT (id) DO NOTHING;
  RAISE NOTICE 'Goal contribution plans: done';

  -- ═══════════════════════════════════════════════════════════════════════
  -- 7. EPFO CONTRIBUTION PROFILES
  -- ═══════════════════════════════════════════════════════════════════════
  INSERT INTO epfo_contribution_profiles
    (id, user_id, account_id, employment_id, kind, mode, percent_num, percent_den, base_amount_minor, frequency, effective_from, is_active)
  VALUES
    (ecp_emp_epf, demo_id, a_epfo, e_emp, 'employee_epf', 'percent', 12, 100, 4000000, 'monthly', '2022-07-18', true),
    (ecp_er_epf,  demo_id, a_epfo, e_emp, 'employer_epf', 'percent',  367, 10000, 4000000, 'monthly', '2022-07-18', true),
    (ecp_er_eps,  demo_id, a_epfo, e_emp, 'eps',          'percent',  833, 10000, 4000000, 'monthly', '2022-07-18', true)
  ON CONFLICT (id) DO NOTHING;
  RAISE NOTICE 'EPFO contribution profiles: done';

  -- ═══════════════════════════════════════════════════════════════════════
  -- 8. EPFO WITHDRAWAL PLAN
  -- ═══════════════════════════════════════════════════════════════════════
  INSERT INTO epfo_withdrawal_plans
    (id, user_id, account_id, amount_minor, expected_date, purpose, expected_destination_account_id, status, created_by)
  VALUES
    (ewp_home, demo_id, a_epfo, 50000000, '2029-04-01',
     'Partial withdrawal for home purchase down payment',
     a_hdfc, 'PLANNED', demo_id)
  ON CONFLICT (id) DO NOTHING;
  RAISE NOTICE 'EPFO withdrawal plan: done';

  -- ═══════════════════════════════════════════════════════════════════════
  -- 9. FINANCIAL PLAN LINKS (accounts + goals linked to Goa plan)
  -- ═══════════════════════════════════════════════════════════════════════
  INSERT INTO financial_plan_accounts (id, plan_id, account_id, user_id) VALUES
    (fpa_hdfc, fp_goa, a_hdfc, demo_id)
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO financial_plan_goals (id, plan_id, goal_id, user_id) VALUES
    (fpg_goa, fp_goa, g_goa, demo_id)
  ON CONFLICT (id) DO NOTHING;
  RAISE NOTICE 'Financial plan links: done';

  -- ═══════════════════════════════════════════════════════════════════════
  -- 10. VEHICLE EXPENSES (tolls, parking)
  -- ═══════════════════════════════════════════════════════════════════════
  INSERT INTO vehicle_expenses
    (id, user_id, vehicle_id, occurred_at, amount_minor, currency, expense_category, description, vendor, odometer)
  VALUES
    (ve_oct_toll,  demo_id, v_honda, '2026-10-08 09:15:00+05:30',  25000, 'INR', 'toll',    'Bangalore–Mysore expressway toll (return)', 'NHAI FastTag',  1826400),
    (ve_nov_park,  demo_id, v_honda, '2026-11-11 13:30:00+05:30',  10000, 'INR', 'parking', 'Phoenix Marketcity parking',                'Phoenix Mall',  1840300),
    (ve_dec_toll,  demo_id, v_honda, '2026-12-20 08:00:00+05:30',  25000, 'INR', 'toll',    'Bangalore–Hassan highway toll',             'NHAI FastTag',  1858200),
    (ve_dec_park,  demo_id, v_honda, '2026-12-23 14:00:00+05:30',  15000, 'INR', 'parking', 'Orion Mall parking — Christmas shopping',   'Orion Mall',    1859100)
  ON CONFLICT (id) DO NOTHING;
  RAISE NOTICE 'Vehicle expenses: done';

  -- ═══════════════════════════════════════════════════════════════════════
  -- 11. VEHICLE MAINTENANCE RECORDS
  -- ═══════════════════════════════════════════════════════════════════════
  INSERT INTO vehicle_maintenance_records
    (id, user_id, vehicle_id, title, maintenance_category, serviced_at, odometer, cost_minor, currency, vendor, notes, next_due_date, next_due_odometer, recurrence_months, recurrence_km, status)
  VALUES
    (vm_apr_service, demo_id, v_honda,
      '20,000 km Annual Service', 'service',
      '2026-04-15 10:00:00+05:30', 1762000, 420000, 'INR',
      'Whitefield Honda Service Centre',
      'Oil change, air filter, brake pads inspection, tire rotation. All OK.',
      '2026-10-15', 1826000, 6, 7500, 'completed'),
    (vm_oct_service, demo_id, v_honda,
      '30-Month Service Check', 'service',
      '2026-10-18 09:30:00+05:30', 1830100, 380000, 'INR',
      'Whitefield Honda Service Centre',
      'Oil + filter change, wheel alignment, AC service check. Wipers replaced.',
      '2027-04-18', 1905000, 6, 7500, 'completed')
  ON CONFLICT (id) DO NOTHING;
  RAISE NOTICE 'Vehicle maintenance records: done';

  -- ═══════════════════════════════════════════════════════════════════════
  -- 12. VEHICLE REMINDERS
  -- ═══════════════════════════════════════════════════════════════════════
  INSERT INTO vehicle_reminders
    (id, user_id, vehicle_id, reminder_type, title, due_date, due_odometer, source_type, source_id, is_dismissed, is_completed)
  VALUES
    (vr_service,   demo_id, v_honda, 'maintenance_date',
      'Next service due — Apr 2027',
      '2027-04-18', 1905000, 'maintenance_record', vm_oct_service, false, false),
    (vr_puc,       demo_id, v_honda, 'document_expiry',
      'PUC Certificate expired — renew now',
      '2026-12-17', NULL, 'vehicle_document', 'd4000001-0002-4000-8000-000000000001', false, false),
    (vr_insurance, demo_id, v_honda, 'document_expiry',
      'Car insurance renews Mar 31, 2027',
      '2027-03-31', NULL, 'vehicle_document', 'd4000001-0001-4000-8000-000000000001', false, false)
  ON CONFLICT (id) DO NOTHING;
  RAISE NOTICE 'Vehicle reminders: done';

  -- ═══════════════════════════════════════════════════════════════════════
  -- 13. BILL DEFINITIONS + PREDICTIONS
  -- ═══════════════════════════════════════════════════════════════════════
  INSERT INTO bill_definitions
    (id, user_id, merchant_pattern, category_id, expected_amount_minor, expected_amount_tolerance_pct, recurrence_interval, detection_source)
  VALUES
    (bd_jio,     demo_id, 'Jio Fiber',   cat_bills,         99900, 5,  'monthly', 'manual'),
    (bd_netflix, demo_id, 'Netflix',      cat_entertainment, 64900, 2,  'monthly', 'manual'),
    (bd_spotify, demo_id, 'Spotify',      cat_entertainment, 14900, 2,  'monthly', 'manual'),
    (bd_bescom,  demo_id, 'BESCOM',       cat_bills,        225000, 25, 'monthly', 'manual')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO bill_predictions
    (id, bill_definition_id, user_id, expected_date, expected_amount_minor, status)
  VALUES
    (bp_jio,     bd_jio,     demo_id, '2027-01-05', 99900,  'open'),
    (bp_netflix, bd_netflix, demo_id, '2027-01-15', 64900,  'open'),
    (bp_spotify, bd_spotify, demo_id, '2027-01-15', 14900,  'open'),
    (bp_bescom,  bd_bescom,  demo_id, '2027-01-22', 225000, 'open')
  ON CONFLICT (id) DO NOTHING;
  RAISE NOTICE 'Bills: done';

  -- ═══════════════════════════════════════════════════════════════════════
  -- 14. IMPORT BATCH (Sep 2026 PDF statement — completed)
  -- ═══════════════════════════════════════════════════════════════════════
  INSERT INTO import_batches
    (id, user_id, source_type, account_id, file_name, file_size_bytes, status, confirmed_at,
     confidence_summary)
  VALUES
    (ib_sep, demo_id, 'pdf_statement', a_hdfc,
     'HDFC_Sep2026_statement.pdf', 182340, 'confirmed',
     '2026-10-04 11:22:00+05:30',
     '{"total":8,"accepted":6,"edited":1,"rejected":1,"avg_confidence":0.91}'::jsonb)
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO import_staged_transactions
    (id, import_batch_id, user_id, raw_payload, normalized_amount_minor, normalized_date,
     normalized_merchant, suggested_category_id, confidence_score, review_status, staged_transaction_type)
  VALUES
    ('d6300001-0001-4000-8000-000000000001', ib_sep, demo_id,
      '{"desc":"UPI/ZOMATO/42931012","amount":782,"date":"2026-09-18","dr_cr":"DR"}'::jsonb,
       78200, '2026-09-18', 'Zomato', cat_dining, 0.95, 'accepted', 'expense'),
    ('d6300001-0002-4000-8000-000000000001', ib_sep, demo_id,
      '{"desc":"EMI HDFC/CARLOAN","amount":10285,"date":"2026-09-03","dr_cr":"DR"}'::jsonb,
       1028500, '2026-09-03', 'HDFC Bank', cat_emi, 0.98, 'accepted', 'expense'),
    ('d6300001-0003-4000-8000-000000000001', ib_sep, demo_id,
      '{"desc":"NEFT/SALARY/TECHCORP","amount":100000,"date":"2026-09-01","dr_cr":"CR"}'::jsonb,
       10000000, '2026-09-01', 'TechCorp Solutions', cat_income, 0.99, 'accepted', 'income'),
    ('d6300001-0004-4000-8000-000000000001', ib_sep, demo_id,
      '{"desc":"UPI/BIGBASKET/REF982","amount":2187,"date":"2026-09-10","dr_cr":"DR"}'::jsonb,
       218700, '2026-09-10', 'BigBasket', cat_groceries, 0.93, 'accepted', 'expense'),
    ('d6300001-0005-4000-8000-000000000001', ib_sep, demo_id,
      '{"desc":"IMPS/PRESTIGE/RENT","amount":20000,"date":"2026-09-02","dr_cr":"DR"}'::jsonb,
       2000000, '2026-09-02', 'Prestige Whitefield', cat_rent, 0.97, 'accepted', 'expense'),
    ('d6300001-0006-4000-8000-000000000001', ib_sep, demo_id,
      '{"desc":"POS/FLIPKART/SALE","amount":4299,"date":"2026-09-24","dr_cr":"DR"}'::jsonb,
       429900, '2026-09-24', 'Flipkart', cat_shopping, 0.88, 'edited', 'expense'),
    ('d6300001-0007-4000-8000-000000000001', ib_sep, demo_id,
      '{"desc":"UPI/HDFC-CC-BILL/PMT","amount":15000,"date":"2026-09-05","dr_cr":"DR"}'::jsonb,
       1500000, '2026-09-05', 'HDFC Regalia CC payment', NULL, 0.72, 'rejected', 'expense'),
    ('d6300001-0008-4000-8000-000000000001', ib_sep, demo_id,
      '{"desc":"NEFT/MF-SIP/ZERODHA","amount":5000,"date":"2026-09-05","dr_cr":"DR"}'::jsonb,
       500000, '2026-09-05', 'Zerodha SIP', cat_other, 0.82, 'accepted', 'expense')
  ON CONFLICT (id) DO NOTHING;
  RAISE NOTICE 'Import batch: done';

  -- ═══════════════════════════════════════════════════════════════════════
  -- 15. SMART SAVE
  -- ═══════════════════════════════════════════════════════════════════════
  -- Config: round up small transactions to next ₹10; 2% on ₹500+
  INSERT INTO smart_save_configs
    (id, user_id, currency, exclusion_threshold_minor, tiers, is_enabled)
  VALUES
    (ss_config, demo_id, 'INR', 50000,
     '[
       {"minAmountMinor":0,"maxAmountMinor":50000,"roundUpToMinor":1000,"fixedContributionMinor":0,"percentageNumerator":0,"percentageDenominator":100},
       {"minAmountMinor":50000,"maxAmountMinor":null,"roundUpToMinor":0,"fixedContributionMinor":0,"percentageNumerator":2,"percentageDenominator":100}
     ]'::jsonb,
     true)
  ON CONFLICT (id) DO NOTHING;

  -- Select HDFC bank account for smart save
  INSERT INTO smart_save_config_accounts (id, config_id, account_id, currency)
    VALUES (ss_cfgacc, ss_config, a_hdfc, 'INR')
    ON CONFLICT (id) DO NOTHING;

  -- Pool: ₹1,738 captured so far (3 allocations)
  INSERT INTO smart_save_pools
    (id, user_id, currency, total_captured_minor, total_pending_cc_minor, total_released_minor, total_reversed_minor)
  VALUES
    (ss_pool, demo_id, 'INR', 173800, 0, 0, 0)
  ON CONFLICT (id) DO NOTHING;

  -- Allocations (3 bank account transactions that triggered smart save)
  -- Oct BESCOM ₹2,184 → 2% = ₹43.68 → ₹4,400 (rounded)
  -- Nov D-Mart ₹1,782 → 2% = ₹35.64 → ₹3,600 (rounded)
  -- Dec BESCOM ₹2,126 → 2% = ₹42.52 → ₹4,300 (rounded)
  -- Actually let's seed exact percent contributions: 2% of each
  INSERT INTO smart_save_allocations
    (id, user_id, currency, source_transaction_id, contribution_minor, config_snapshot, status, captured_at)
  VALUES
    (ssa_1, demo_id, 'INR',
      'd3400001-0022-0000-8000-000000000001',  -- Oct BESCOM
      43600,
      '{"currency":"INR","exclusionThresholdMinor":50000,"tiers":[{"minAmountMinor":0,"maxAmountMinor":50000,"roundUpToMinor":1000,"fixedContributionMinor":0,"percentageNumerator":0,"percentageDenominator":100},{"minAmountMinor":50000,"maxAmountMinor":null,"roundUpToMinor":0,"fixedContributionMinor":0,"percentageNumerator":2,"percentageDenominator":100}]}'::jsonb,
      'confirmed',
      '2026-10-22 22:00:00+05:30'),
    (ssa_2, demo_id, 'INR',
      'd3400002-0018-0000-8000-000000000001',  -- Nov D-Mart
      35600,
      '{"currency":"INR","exclusionThresholdMinor":50000,"tiers":[{"minAmountMinor":0,"maxAmountMinor":50000,"roundUpToMinor":1000,"fixedContributionMinor":0,"percentageNumerator":0,"percentageDenominator":100},{"minAmountMinor":50000,"maxAmountMinor":null,"roundUpToMinor":0,"fixedContributionMinor":0,"percentageNumerator":2,"percentageDenominator":100}]}'::jsonb,
      'confirmed',
      '2026-11-18 22:00:00+05:30'),
    (ssa_3, demo_id, 'INR',
      'd3400003-0022-0000-8000-000000000001',  -- Dec BESCOM
      42500,
      '{"currency":"INR","exclusionThresholdMinor":50000,"tiers":[{"minAmountMinor":0,"maxAmountMinor":50000,"roundUpToMinor":1000,"fixedContributionMinor":0,"percentageNumerator":0,"percentageDenominator":100},{"minAmountMinor":50000,"maxAmountMinor":null,"roundUpToMinor":0,"fixedContributionMinor":0,"percentageNumerator":2,"percentageDenominator":100}]}'::jsonb,
      'confirmed',
      '2026-12-22 22:00:00+05:30')
  ON CONFLICT (id) DO NOTHING;

  -- Smart save events (inserting captured events AFTER allocations so trigger finds them)
  INSERT INTO smart_save_events
    (id, user_id, currency, event_type, allocation_id, amount_minor, metadata, idempotency_key)
  VALUES
    ('d6440001-0001-4000-8000-000000000001', demo_id, 'INR', 'captured', ssa_1, 43600,
      '{"transaction_id":"d3400001-0022-0000-8000-000000000001"}'::jsonb,
      'capture:d3400001-0022-0000-8000-000000000001'),
    ('d6440001-0002-4000-8000-000000000001', demo_id, 'INR', 'captured', ssa_2, 35600,
      '{"transaction_id":"d3400002-0018-0000-8000-000000000001"}'::jsonb,
      'capture:d3400002-0018-0000-8000-000000000001'),
    ('d6440001-0003-4000-8000-000000000001', demo_id, 'INR', 'captured', ssa_3, 42500,
      '{"transaction_id":"d3400003-0022-0000-8000-000000000001"}'::jsonb,
      'capture:d3400003-0022-0000-8000-000000000001')
  ON CONFLICT (id) DO NOTHING;
  RAISE NOTICE 'Smart Save: done';

  -- ═══════════════════════════════════════════════════════════════════════
  -- 16. TRANSACTION ITEMS (BigBasket Oct grocery itemization)
  -- ═══════════════════════════════════════════════════════════════════════
  -- Mark parent transaction as itemized (clears category_id as required by trigger)
  UPDATE transactions
    SET is_itemized = true, category_id = NULL
  WHERE id = 'd3400001-0007-0000-8000-000000000001'
    AND user_id = demo_id
    AND is_itemized = false;

  INSERT INTO transaction_items
    (id, transaction_id, user_id, item_name, brand, amount_minor, category_id)
  VALUES
    ('d6500001-0001-4000-8000-000000000001', 'd3400001-0007-0000-8000-000000000001', demo_id,
      'Basmati Rice 5 kg', 'India Gate', 46000, cat_groceries),
    ('d6500001-0002-4000-8000-000000000001', 'd3400001-0007-0000-8000-000000000001', demo_id,
      'Toor Dal 1 kg', 'Tata Sampann', 16800, cat_groceries),
    ('d6500001-0003-4000-8000-000000000001', 'd3400001-0007-0000-8000-000000000001', demo_id,
      'Mixed Vegetables (1 kg bundle)', NULL, 32400, cat_groceries),
    ('d6500001-0004-4000-8000-000000000001', 'd3400001-0007-0000-8000-000000000001', demo_id,
      'Seasonal Fruits Box', NULL, 54900, cat_groceries),
    ('d6500001-0005-4000-8000-000000000001', 'd3400001-0007-0000-8000-000000000001', demo_id,
      'Surf Excel Liquid 2 L', 'Surf Excel', 36500, cat_groceries),
    ('d6500001-0006-4000-8000-000000000001', 'd3400001-0007-0000-8000-000000000001', demo_id,
      'Amul Full Cream Milk 6×1L', 'Amul', 48200, cat_groceries)
  ON CONFLICT (id) DO NOTHING;
  RAISE NOTICE 'Transaction items: done';

  -- ═══════════════════════════════════════════════════════════════════════
  -- 17. GMAIL FINANCIAL CANDIDATES (pending review)
  -- ═══════════════════════════════════════════════════════════════════════
  -- Two unreviewed candidates from Gmail extraction:
  -- (a) Zomato order confirmation from Dec 10 (pending match to transaction)
  -- (b) HDFC CC statement email (statement type)
  INSERT INTO gmail_financial_candidates
    (id, user_id, gmail_message_id, gmail_thread_id, sender, subject,
     received_at, parser_version, candidate_type, direction,
     account_id, suggested_category_id, normalized_amount_minor, currency,
     normalized_date, normalized_merchant, confidence_score, review_status)
  VALUES
    ('d6600001-0001-4000-8000-000000000001', demo_id,
      '18c4a1b2d3e4f501', '18c4a1b2d3e4f500',
      'noreply@zomato.com', 'Your Zomato order #ZO-2024891234 is confirmed',
      '2026-12-10 20:34:00+05:30', 'v2.3', 'transaction', 'expense',
      a_cc, cat_dining, 89200, 'INR', '2026-12-10', 'Zomato',
      0.94, 'pending'),
    ('d6600001-0002-4000-8000-000000000001', demo_id,
      '18d5b2c3e4f50602', '18d5b2c3e4f50600',
      'alerts@hdfcbank.com',
      'Your HDFC Bank Credit Card Statement for Nov 2026 is ready',
      '2026-12-05 09:15:00+05:30', 'v2.3', 'statement', NULL,
      a_cc, NULL, 1437900, 'INR', '2026-11-30', 'HDFC Bank',
      0.87, 'pending')
  ON CONFLICT (id) DO NOTHING;
  RAISE NOTICE 'Gmail candidates: done';

  RAISE NOTICE '✅ All modules seeded for %', demo_id;
END $$;
