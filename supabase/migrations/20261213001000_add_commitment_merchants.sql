-- Adds merchants commonly seen in Indian commitment/subscription records
-- that were missing from the catalog: Star Health, Google Workspace, ChatGPT/OpenAI,
-- Fibe, KreditBee, Finnable, MoneyView, Royal Enfield, and ICICI Prudential Life.
--
-- Aliases cover normalized forms of typical commitment names so the auto-resolver
-- can link existing and new commitments without user intervention.
-- ON CONFLICT DO NOTHING makes this re-runnable (idempotent).

INSERT INTO public.merchants (canonical_name, normalized_name, entity_type, aliases, website_domain, verification_status, identity_source)
VALUES
  -- Insurance
  ('Star Health',
   'star health',
   'business',
   ARRAY[
     'star health insurance',
     'star health and allied insurance',
     'family star health insurance',
     'myself star health insurance',
     'myself - star health insurance',
     'star health allied insurance',
     'starhealth'
   ],
   'starhealth.in',
   'curated',
   'seed'),

  ('ICICI Prudential Life',
   'icici prudential life',
   'business',
   ARRAY[
     'icici prudential',
     'icici prudential life insurance',
     'icici term insurance',
     'icici term life',
     'myself icici term insurance',
     'icici pru life',
     'iciciprulife'
   ],
   'iciciprulife.com',
   'curated',
   'seed'),

  -- Productivity / SaaS
  ('Google Workspace',
   'google workspace',
   'business',
   ARRAY[
     'google workspace subscription',
     'g suite',
     'google apps',
     'google workspace - hello',
     'workspace google'
   ],
   'workspace.google.com',
   'curated',
   'seed'),

  ('ChatGPT',
   'chatgpt',
   'business',
   ARRAY[
     'chatgpt subscription',
     'openai',
     'openai subscription',
     'chat gpt',
     'openai chatgpt'
   ],
   'openai.com',
   'curated',
   'seed'),

  -- Lending / NBFC
  ('Fibe',
   'fibe',
   'business',
   ARRAY[
     'fibe loan',
     'fibe emi',
     'fibe loan emi',
     'early salary',
     'earlysalary',
     'fibe instant loan'
   ],
   'fibe.in',
   'curated',
   'seed'),

  ('KreditBee',
   'kreditbee',
   'business',
   ARRAY[
     'kredit bee',
     'kreditbee loan',
     'kreditbee emi',
     'kreditbee loan emi',
     'kreditbee instant loan'
   ],
   'kreditbee.com',
   'curated',
   'seed'),

  ('Finnable',
   'finnable',
   'business',
   ARRAY[
     'finnable loan',
     'finnable emi',
     'finnable loan emi',
     'finnable credit',
     'finnable early closure'
   ],
   'finnable.in',
   'curated',
   'seed'),

  ('MoneyView',
   'moneyview',
   'business',
   ARRAY[
     'money view',
     'money view loan',
     'moneyview loan',
     'money view emi',
     'money view loan emi',
     'whizdm innovations'
   ],
   'moneyview.in',
   'curated',
   'seed'),

  -- Automotive / EMI
  ('Royal Enfield',
   'royal enfield',
   'business',
   ARRAY[
     're hunter',
     'royal enfield emi',
     're hunter bike emi',
     're hunter emi',
     'royal enfield motors',
     'eicher motors royal enfield'
   ],
   'royalenfield.com',
   'curated',
   'seed')

ON CONFLICT DO NOTHING;
