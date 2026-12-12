-- Run only after 20261212220000_automatic_merchant_identity_resolution.
-- Uses the common matcher once per distinct owner/raw merchant.
-- Preserve raw domain hints: normalizing before resolution could erase an
-- unverified TLD and incorrectly turn an unrelated website into a known brand.
-- Never overwrites identities, touches financial fields, or revives deleted rows.
BEGIN;
CREATE TEMP TABLE merchant_backfill_matches ON COMMIT DROP AS
WITH names AS MATERIALIZED (
  SELECT DISTINCT user_id, lower(btrim(merchant)) AS name
  FROM public.transactions
  WHERE merchant_identity_id IS NULL AND deleted_at IS NULL
    AND type IN ('expense', 'income') AND nullif(btrim(merchant), '') IS NOT NULL
)
SELECT user_id, name, public.resolve_merchant_identity(user_id, name) AS merchant_id FROM names;

CREATE TEMP TABLE merchant_backfill_before ON COMMIT DROP AS
SELECT t.id, to_jsonb(t) AS row_data, m.merchant_id
FROM public.transactions t JOIN merchant_backfill_matches m
  ON m.user_id = t.user_id AND m.name = lower(btrim(t.merchant))
WHERE m.merchant_id IS NOT NULL AND t.merchant_identity_id IS NULL
  AND t.deleted_at IS NULL AND t.type IN ('expense', 'income')
FOR UPDATE OF t;

UPDATE public.transactions t SET merchant_identity_id = b.merchant_id
FROM merchant_backfill_before b WHERE t.id = b.id AND t.merchant_identity_id IS NULL
  AND t.deleted_at IS NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM merchant_backfill_before b JOIN public.transactions t USING(id)
    CROSS JOIN LATERAL jsonb_object_keys(b.row_data) k(key)
    WHERE k.key NOT IN ('merchant_identity_id', 'updated_at')
      AND (b.row_data -> k.key) IS DISTINCT FROM (to_jsonb(t) -> k.key)
  ) THEN RAISE EXCEPTION 'merchant_backfill_preservation_failed'; END IF;
END;
$$;
SELECT count(*) AS linked_records, count(DISTINCT merchant_id) AS canonical_identities
FROM merchant_backfill_before;
COMMIT;
