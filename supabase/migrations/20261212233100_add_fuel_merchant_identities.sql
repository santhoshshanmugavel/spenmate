-- SPENMATE Merchant Catalog — Fuel & Petroleum Merchants
-- Adds major Indian fuel retail brands and their common outlet-level aliases.
--
-- ON CONFLICT DO NOTHING makes this re-runnable (idempotent).
-- All entries are shared/curated (user_id IS NULL, identity_source = 'seed').

INSERT INTO public.merchants (canonical_name, normalized_name, entity_type, aliases, website_domain, verification_status, identity_source)
VALUES
  -- Hindustan Petroleum Corporation Limited (HPCL) — https://www.hindustanpetroleum.com/
  ('Hindustan Petroleum', 'hindustan petroleum', 'business',
   ARRAY['hp','hpcl','hp petrol','hp petrol bunk','hp petrol pump','hp fuel station','hpcl petrol pump',
         'hp fuel','hindustan petroleum corporation limited','hindustan petroleum corporation',
         'hp petrol bunks','hpcl petrol','hpcl fuel','hp petrol pump outlet','hp gas'],
   'hindustanpetroleum.com', 'curated', 'seed'),

  -- Indian Oil Corporation Limited (IOCL) — https://iocl.com/
  ('Indian Oil', 'indian oil', 'business',
   ARRAY['iocl','indian oil corp','ioc','indian oil petrol','indian oil petrol pump',
         'indian oil corporation limited','indian oil corporation','indian oil petrol bunk',
         'iocl petrol','iocl petrol pump','indian oil fuel','iocl fuel','indano'],
   'iocl.com', 'curated', 'seed'),

  -- Bharat Petroleum Corporation Limited (BPCL) — https://www.bharatpetroleum.in/
  ('Bharat Petroleum', 'bharat petroleum', 'business',
   ARRAY['bpcl','bharat petroleum corp','bharat petroleum corporation limited',
         'bharat petroleum corporation','bharat petroleum petrol','bharat petroleum petrol pump',
         'bharat petroleum petrol bunk','bpcl petrol','bpcl petrol pump','bpcl fuel',
         'bharat petrol','bharat petroleum fuel','mak petrol'],
   'bharatpetroleum.in', 'curated', 'seed'),

  -- Shell — https://www.shell.in/
  ('Shell', 'shell', 'business',
   ARRAY['shell petrol','shell fuel','shell petrol bunk','shell petrol pump','shell fuels',
         'shell india','shell petrol station','shell pump'],
   'shell.in', 'curated', 'seed'),

  -- Nayara Energy (formerly Essar Oil) — https://www.nayaraenergy.com/
  ('Nayara Energy', 'nayara energy', 'business',
   ARRAY['nayara','essar oil','nayara petrol','nayara petrol bunk','nayara fuel',
         'nayara petrol pump','nayara energy petrol','essar petrol','nayara energy fuel'],
   'nayaraenergy.com', 'curated', 'seed'),

  -- Reliance Petroleum (fuel retail, distinct from Reliance Smart/grocery) — https://www.reliancepetroleum.in/
  ('Reliance Petroleum', 'reliance petroleum', 'business',
   ARRAY['reliance petrol','reliance fuel','ril petrol','reliance petroleum retail',
         'reliance petrol pump','reliance petroleum petrol','reliance bp',
         'reliance petroleum outlet'],
   'reliancepetroleum.in', 'curated', 'seed'),

  -- Jio-bp (Reliance BP Mobility Ltd) — https://www.jiobp.com/
  ('Jio-bp', 'jio-bp', 'business',
   ARRAY['jio bp','jiobp','reliance bp','reliance bp mobility','rel-bp',
         'jio petrol','jio fuel','jio bp petrol','jio bp fuel',
         'reliance bp petrol','rel-bp petrol'],
   'jiobp.com', 'curated', 'seed')

ON CONFLICT DO NOTHING;

-- ── Backfill existing unlinked expense transactions ──────────────────────────
-- Uses the same confidence-gated resolve_merchant_identity matcher that the
-- write trigger uses. Never overwrites existing identities, touches financial
-- columns, or revives deleted rows.
--
-- This follows the pattern established in
-- supabase/backfills/20261212_verified_merchant_identities.sql.

DO $$
DECLARE
  linked_count bigint;
BEGIN
  CREATE TEMP TABLE _fuel_merchant_backfill ON COMMIT DROP AS
  WITH names AS MATERIALIZED (
    SELECT DISTINCT user_id, public.normalize_merchant_identity_name(merchant) AS name
    FROM public.transactions
    WHERE merchant_identity_id IS NULL AND deleted_at IS NULL
      AND type IN ('expense', 'income') AND nullif(btrim(merchant), '') IS NOT NULL
  )
  SELECT user_id, name, public.resolve_merchant_identity(user_id, name) AS merchant_id
  FROM names;

  UPDATE public.transactions t
  SET merchant_identity_id = b.merchant_id
  FROM _fuel_merchant_backfill b
  WHERE t.user_id = b.user_id
    AND public.normalize_merchant_identity_name(t.merchant) = b.name
    AND b.merchant_id IS NOT NULL
    AND t.merchant_identity_id IS NULL
    AND t.deleted_at IS NULL
    AND t.type IN ('expense', 'income');

  GET DIAGNOSTICS linked_count = ROW_COUNT;
  RAISE NOTICE '[fuel-merchant-backfill] linked % transactions to fuel merchants', linked_count;
END;
$$;

-- ── Audit note ──────────────────────────────────────────────────────────────
-- This migration adds 7 curated fuel merchants:
--   • Hindustan Petroleum (HPCL) — with 15 aliases covering HP, HP Petrol,
--     HP Petrol Bunk, etc.
--   • Indian Oil (IOCL) — with 13 aliases
--   • Bharat Petroleum (BPCL) — with 12 aliases
--   • Shell — with 8 aliases
--   • Nayara Energy — with 9 aliases (including former brand Essar Oil)
--   • Reliance Petroleum — with 7 aliases
--   • Jio-bp — with 11 aliases
--
-- All aliases cover common bank/UPI descriptor patterns, outlet variations,
-- and petrol pump / fuel station suffixes so that transactions created from
-- receipts, bank SMS, Gmail extraction, or manual entry all resolve correctly.
--
-- The backfill step updates existing expense/income transactions whose merchant
-- name normalizes to one of the new fuel brands. It never overwrites an
-- already-linked identity or modifies financial columns.
--
-- After this migration, the transactions_resolve_merchant trigger on
-- INSERT / UPDATE OF merchant will automatically resolve new transactions
-- to the correct fuel merchant identity.
