-- DE08-A: preserve all extracted financial-event identifiers on gmail candidates.
--
-- Background (DE-08 investigation, 2026-12-23):
-- The existing reference_id column stores only identifiers[0] from the extraction
-- result. Because a single payment can generate emails from different sources
-- (bank, gateway, merchant), each carrying a different identifier type (upi_ref,
-- utr, bank_ref, opaque), a single-value column discards evidence that could link
-- candidates to the same real-world payment.
--
-- This migration adds reference_ids (jsonb) to store every IdentifierEvidence
-- record extracted from the email: [{"type":"upi_ref","value":"..."}, ...].
-- reference_id is preserved unchanged for backward compatibility.
--
-- Query pattern: find other accepted candidates for the same user whose
-- reference_ids contains any element that also appears in the caller's list:
--   WHERE user_id = $1
--     AND id <> $2
--     AND reference_ids @> '[{"type":"upi_ref","value":"X"}]'::jsonb
-- A GIN index on reference_ids (jsonb_path_ops) makes each @> lookup O(log n).
--
-- Backfill: sets reference_ids from reference_id where the type can be inferred
-- from extraction_warnings->>'identifiers'; falls back to [{"type":"opaque",
-- "value":reference_id}] for rows whose extraction_warnings lack the structured
-- identifiers array. Rows with NULL reference_id receive [].
--
-- DO NOT APPLY to production without explicit authorization.

ALTER TABLE public.gmail_financial_candidates
  ADD COLUMN IF NOT EXISTS reference_ids jsonb NOT NULL DEFAULT '[]'::jsonb;

-- GIN index for containment lookups: reference_ids @> '[{"type":T,"value":V}]'
-- jsonb_path_ops covers @> and @? but not key-existence operators. Partial
-- (non-empty arrays only) keeps the index selective for the common case.
CREATE INDEX IF NOT EXISTS gmail_financial_candidates_reference_ids_idx
  ON public.gmail_financial_candidates USING gin(reference_ids jsonb_path_ops)
  WHERE jsonb_array_length(reference_ids) > 0;

-- Backfill historical rows.
-- For rows where extraction_warnings already stores the full identifiers array
-- (all rows written by parser v1+ after migration 20260904000001), rebuild
-- reference_ids from it. For older rows or rows with no structured identifiers,
-- fall back to wrapping reference_id as an opaque entry. Rows with no
-- reference_id at all keep the default [].
DO $$
DECLARE
  r RECORD;
  ids jsonb;
BEGIN
  FOR r IN
    SELECT id, reference_id,
           extraction_warnings->'identifiers' AS raw_ids
      FROM public.gmail_financial_candidates
     WHERE reference_ids = '[]'::jsonb
  LOOP
    -- Prefer the full structured identifiers array from extraction_warnings.
    IF r.raw_ids IS NOT NULL AND jsonb_typeof(r.raw_ids) = 'array'
       AND jsonb_array_length(r.raw_ids) > 0 THEN
      -- Filter to elements that have string "type" and non-empty string "value".
      SELECT jsonb_agg(elem)
        INTO ids
        FROM jsonb_array_elements(r.raw_ids) AS elem
       WHERE elem->>'type' IS NOT NULL
         AND length(trim(elem->>'value')) > 0;
      ids := COALESCE(ids, '[]'::jsonb);
    -- Fall back: wrap reference_id as opaque if structured array is absent.
    ELSIF r.reference_id IS NOT NULL AND length(trim(r.reference_id)) > 0 THEN
      ids := jsonb_build_array(
               jsonb_build_object('type', 'opaque', 'value', trim(r.reference_id))
             );
    ELSE
      ids := '[]'::jsonb;
    END IF;

    IF ids <> '[]'::jsonb THEN
      UPDATE public.gmail_financial_candidates
         SET reference_ids = ids
       WHERE id = r.id;
    END IF;
  END LOOP;
END;
$$;

COMMENT ON COLUMN public.gmail_financial_candidates.reference_ids IS
  'All financial-event identifiers extracted from the email, preserved as a typed '
  'JSONB array: [{"type":"upi_ref"|"utr"|"bank_ref"|"card_auth_code"|"opaque", '
  '"value":"..."},...]. Used for cross-candidate duplicate detection (DE-08). '
  'reference_id (legacy single-value column) is preserved unchanged.';
