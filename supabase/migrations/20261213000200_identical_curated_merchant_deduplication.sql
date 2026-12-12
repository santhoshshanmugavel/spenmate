-- Consolidate only identical seeded brand/name/verified-domain records.
-- Different brands or domains remain ambiguous; private identities are untouched.
-- Preserve every identity row, asset and transaction association.
CREATE TEMP TABLE identical_merchant_seeds ON COMMIT DROP AS
SELECT id, first_value(id) OVER (
  PARTITION BY normalized_name, lower(canonical_name), lower(website_domain)
  ORDER BY (logo_asset_id IS NOT NULL) DESC, created_at, id
) AS canonical_id
FROM public.merchants
WHERE user_id IS NULL AND verification_status='curated'
  AND identity_source='seed' AND website_domain IS NOT NULL;

-- Retain all verified aliases from equivalent seed records on their canonical row.
UPDATE public.merchants m SET aliases = merged.aliases
FROM (
  SELECT s.canonical_id, array_agg(DISTINCT alias ORDER BY alias) AS aliases
  FROM identical_merchant_seeds s JOIN public.merchants source ON source.id=s.id
  CROSS JOIN LATERAL unnest(source.aliases) alias
  WHERE s.canonical_id IN (
    SELECT canonical_id FROM identical_merchant_seeds GROUP BY canonical_id HAVING count(*)>1
  )
  GROUP BY s.canonical_id
) merged
WHERE m.id=merged.canonical_id AND m.aliases IS DISTINCT FROM merged.aliases;

UPDATE public.merchants m SET verification_status='unverified'
FROM identical_merchant_seeds s
WHERE m.id=s.id AND s.id<>s.canonical_id;

-- Existing INSERT ... ON CONFLICT DO NOTHING catalogue seeds are now truly
-- idempotent, while genuinely ambiguous names/aliases can still coexist safely.
CREATE UNIQUE INDEX merchants_identical_curated_seed_unique
ON public.merchants (normalized_name, lower(canonical_name), lower(website_domain))
WHERE user_id IS NULL AND verification_status='curated'
  AND identity_source='seed' AND website_domain IS NOT NULL;

-- Rollback: DROP INDEX public.merchants_identical_curated_seed_unique.
-- Restore duplicate verification only after verifying that it is intentional.
