-- SPENMATE Merchant Identity Engine — Phase 1: Foundation
-- Creates the two-tier merchant registry (shared + private),
-- asset cache table, indexes, RLS, and seeds curated shared merchants.
--
-- Design:
--   merchants.user_id IS NULL  → shared/curated (globally readable)
--   merchants.user_id = <uuid> → private (owner-scoped)
--
-- The merchants → merchant_assets circular FK is bootstrapped in three steps:
--   1. Create merchants without the logo_asset_id FK
--   2. Create merchant_assets with FK to merchants
--   3. Back-patch the FK on merchants.logo_asset_id

-- ---------------------------------------------------------------------------
-- Step 1: merchants table (no logo_asset_id FK yet)
-- ---------------------------------------------------------------------------

CREATE TABLE public.merchants (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             uuid REFERENCES auth.users ON DELETE CASCADE,
  canonical_name      text NOT NULL,
  normalized_name     text NOT NULL,
  entity_type         text NOT NULL DEFAULT 'business'
                        CHECK (entity_type IN ('business', 'person', 'government', 'utility')),
  aliases             text[] NOT NULL DEFAULT '{}',
  website_domain      text,
  verification_status text NOT NULL DEFAULT 'unverified'
                        CHECK (verification_status IN ('unverified', 'user_confirmed', 'curated')),
  identity_source     text NOT NULL DEFAULT 'inferred'
                        CHECK (identity_source IN ('inferred', 'user_manual', 'import', 'receipt', 'gmail', 'backfill', 'seed')),
  logo_asset_id       uuid,                               -- FK added in Step 3 below
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- Search indexes (required for autocomplete performance; see §15)
CREATE INDEX merchants_normalized_name_idx ON public.merchants (normalized_name);
CREATE INDEX merchants_user_id_idx          ON public.merchants (user_id) WHERE user_id IS NOT NULL;
CREATE INDEX merchants_website_domain_idx   ON public.merchants (website_domain) WHERE website_domain IS NOT NULL;
-- GIN index for alias array membership queries
CREATE INDEX merchants_aliases_gin_idx ON public.merchants USING GIN (aliases);

-- RLS
ALTER TABLE public.merchants ENABLE ROW LEVEL SECURITY;

-- Users can read shared merchants (user_id IS NULL) and their own private merchants
CREATE POLICY "read shared and own merchants" ON public.merchants
  FOR SELECT USING (user_id IS NULL OR user_id = auth.uid());

-- Users can only insert private merchants owned by themselves
CREATE POLICY "insert own private merchants" ON public.merchants
  FOR INSERT WITH CHECK (user_id = auth.uid());

-- Users can only update their own private merchants
CREATE POLICY "update own private merchants" ON public.merchants
  FOR UPDATE USING (user_id = auth.uid());

-- Service role can insert shared/curated merchants (no user_id); no authenticated-user INSERT policy needed for shared tier
-- (The seed inserts below and the logo pipeline both run under service role, which bypasses RLS.)

COMMENT ON TABLE public.merchants IS
  'Two-tier merchant registry. user_id IS NULL = curated/shared (globally readable). '
  'user_id = owner uuid = private (owner-scoped). '
  'See SPENMATE_MERCHANT_IDENTITY_SPEC.md §5.';

-- ---------------------------------------------------------------------------
-- Step 2: merchant_assets table
-- ---------------------------------------------------------------------------

CREATE TABLE public.merchant_assets (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id   uuid NOT NULL REFERENCES public.merchants ON DELETE CASCADE,
  provider      text NOT NULL DEFAULT 'logo_dev',
  provider_ref  text NOT NULL,                            -- domain key sent to Logo.dev
  storage_path  text,                                     -- path in merchant-logos bucket
  mime_type     text,
  fetched_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz,                              -- NULL = no forced expiry
  UNIQUE (merchant_id, provider)
);

-- Index to support getMerchantAsset lookups by merchant_id
CREATE INDEX merchant_assets_merchant_id_idx ON public.merchant_assets (merchant_id);

-- RLS: authenticated users can read assets for merchants they can see
ALTER TABLE public.merchant_assets ENABLE ROW LEVEL SECURITY;

CREATE POLICY "read merchant assets" ON public.merchant_assets
  FOR SELECT USING (
    merchant_id IN (
      SELECT id FROM public.merchants
      WHERE user_id IS NULL OR user_id = auth.uid()
    )
  );
-- INSERT/UPDATE/DELETE of assets is service-role only (logo pipeline runs as service role)

COMMENT ON TABLE public.merchant_assets IS
  'Cached logo assets for merchants. One row per (merchant_id, provider). '
  'storage_path points to merchant-logos Supabase Storage bucket. '
  'Fetched once per unique domain; reused across users for shared merchants.';

-- ---------------------------------------------------------------------------
-- Step 3: Back-patch the logo_asset_id FK on merchants
-- ---------------------------------------------------------------------------

ALTER TABLE public.merchants
  ADD CONSTRAINT merchants_logo_asset_id_fkey
    FOREIGN KEY (logo_asset_id) REFERENCES public.merchant_assets (id)
    ON DELETE SET NULL;

-- updated_at trigger (mirrors the pattern used by transactions/goals/bills)
CREATE OR REPLACE FUNCTION public.merchants_set_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER merchants_set_updated_at
  BEFORE UPDATE ON public.merchants
  FOR EACH ROW EXECUTE FUNCTION public.merchants_set_updated_at();

-- ---------------------------------------------------------------------------
-- Step 4: Seed curated shared merchants
-- ---------------------------------------------------------------------------
-- These are inserted under service role (user_id IS NULL, identity_source = 'seed').
-- website_domain is used by the logo pipeline in Phase 5.
-- ON CONFLICT DO NOTHING makes this re-runnable (idempotent).

INSERT INTO public.merchants (canonical_name, normalized_name, entity_type, aliases, website_domain, verification_status, identity_source)
VALUES
  -- Food delivery
  ('Swiggy',          'swiggy',          'business', ARRAY['swiggy food','swiggy instamart','swiggy genie'],    'swiggy.com',       'curated', 'seed'),
  ('Zomato',          'zomato',          'business', ARRAY['zomato food','zomato delivery','hyperpure'],          'zomato.com',       'curated', 'seed'),

  -- E-commerce
  ('Amazon',          'amazon',          'business', ARRAY['amazon india','amazon.in','amazon pay','amzn'],       'amazon.in',        'curated', 'seed'),
  ('Flipkart',        'flipkart',        'business', ARRAY['flipkart internet','fk'],                              'flipkart.com',     'curated', 'seed'),
  ('Myntra',          'myntra',          'business', ARRAY['myntra designs','myntra fashion'],                     'myntra.com',       'curated', 'seed'),
  ('Meesho',          'meesho',          'business', ARRAY['meesho supply'],                                       'meesho.com',       'curated', 'seed'),

  -- Streaming
  ('Netflix',         'netflix',         'business', ARRAY['netflix subscription','netflixsubscription'],          'netflix.com',      'curated', 'seed'),
  ('Hotstar',         'hotstar',         'business', ARRAY['disney hotstar','disney+ hotstar','jiohotstar'],       'hotstar.com',      'curated', 'seed'),
  ('Spotify',         'spotify',         'business', ARRAY['spotify ab','spotify premium'],                        'spotify.com',      'curated', 'seed'),
  ('YouTube',         'youtube',         'business', ARRAY['youtube premium','google youtube'],                    'youtube.com',      'curated', 'seed'),
  ('Prime Video',     'prime video',     'business', ARRAY['amazon prime','amazon prime video','primevideo'],      'primevideo.com',   'curated', 'seed'),
  ('SonyLIV',         'sonyliv',         'business', ARRAY['sony liv','sony liv premium'],                         'sonyliv.com',      'curated', 'seed'),

  -- Banks
  ('HDFC Bank',       'hdfc bank',       'utility',  ARRAY['hdfc','hdfcbank','hdfc bank ltd'],                    'hdfcbank.com',     'curated', 'seed'),
  ('ICICI Bank',      'icici bank',      'utility',  ARRAY['icici','icicibankid','icici bank ltd'],                'icicibank.com',    'curated', 'seed'),
  ('SBI',             'sbi',             'utility',  ARRAY['state bank of india','state bank','sbi bank'],        'sbi.co.in',        'curated', 'seed'),
  ('Axis Bank',       'axis bank',       'utility',  ARRAY['axis','axisbank','axis bank ltd'],                    'axisbank.com',     'curated', 'seed'),
  ('Kotak',           'kotak',           'utility',  ARRAY['kotak bank','kotak mahindra bank','kotak811'],        'kotak.com',        'curated', 'seed'),
  ('IDFC FIRST Bank', 'idfc first bank', 'utility',  ARRAY['idfc','idfcfirstbank','idfc bank'],                   'idfcfirstbank.com','curated', 'seed'),

  -- UPI / Payments
  ('Google Pay',      'google pay',      'business', ARRAY['gpay','googlepay','google payment'],                  'pay.google.com',   'curated', 'seed'),
  ('PhonePe',         'phonepe',         'business', ARRAY['phone pe','phonepe payment'],                         'phonepe.com',      'curated', 'seed'),
  ('Paytm',           'paytm',           'business', ARRAY['paytm payments','one97 communications'],              'paytm.com',        'curated', 'seed'),
  ('CRED',            'cred',            'business', ARRAY['cred club','dreamplug'],                              'cred.club',        'curated', 'seed'),

  -- Ride / Travel
  ('Ola',             'ola',             'business', ARRAY['ola cabs','ola electric','anijin'],                   'olacabs.com',      'curated', 'seed'),
  ('Uber',            'uber',            'business', ARRAY['uber india','uber technologies'],                     'uber.com',         'curated', 'seed'),
  ('Rapido',          'rapido',          'business', ARRAY['roppen transportation'],                               'rapido.bike',      'curated', 'seed'),
  ('MakeMyTrip',      'makemytrip',      'business', ARRAY['mmt','make my trip'],                                 'makemytrip.com',   'curated', 'seed'),
  ('IRCTC',           'irctc',           'government',ARRAY['indian railway catering','railway booking'],         'irctc.co.in',      'curated', 'seed'),

  -- Utilities
  ('BSNL',            'bsnl',            'utility',  ARRAY['bharat sanchar nigam','bsnl broadband'],              'bsnl.co.in',       'curated', 'seed'),
  ('Jio',             'jio',             'utility',  ARRAY['reliance jio','jio recharge','jio fiber'],            'jio.com',          'curated', 'seed'),
  ('Airtel',          'airtel',          'utility',  ARRAY['bharti airtel','airtel recharge','airtel xstream'],   'airtel.in',        'curated', 'seed'),
  ('Vi',              'vi',              'utility',  ARRAY['vodafone idea','vodafone','idea','vi mobile'],        'myvi.in',          'curated', 'seed')
ON CONFLICT DO NOTHING;
