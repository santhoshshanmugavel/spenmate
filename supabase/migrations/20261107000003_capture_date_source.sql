-- ATC Sprint 1 — R3: add date_source provenance to capture_candidates.
--
-- null    = date unknown; parser could not extract; user has not confirmed.
--           The mobile UI will warn the user before they accept.
-- 'parser_extracted' = date came from notification text parsing.
-- 'user_confirmed'   = user explicitly edited / confirmed the date field.
--
-- ROLLBACK: ALTER TABLE capture_candidates DROP COLUMN IF EXISTS date_source;

ALTER TABLE public.capture_candidates
  ADD COLUMN IF NOT EXISTS date_source text
  CONSTRAINT capture_candidates_date_source_check
    CHECK (date_source IN ('parser_extracted', 'user_confirmed'));

-- Back-fill: existing rows with a non-null occurred_at came from parsing.
UPDATE public.capture_candidates
  SET date_source = 'parser_extracted'
  WHERE occurred_at IS NOT NULL
    AND date_source IS NULL;
