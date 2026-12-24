-- DE08-B-0: Correct GIN index eligibility for reference_ids containment queries.
--
-- Problem (confirmed by query-plan analysis, 2026-12-23):
-- Migration 20261223000001 created a partial GIN index with predicate
-- WHERE (jsonb_array_length(reference_ids) > 0). This predicate makes the index
-- ineligible for the actual advisory-match query:
--
--   reference_ids @> '[{"type":"T","value":"V"}]'::jsonb
--
-- PostgreSQL cannot prove that a successful @> match implies
-- jsonb_array_length(reference_ids) > 0 (it cannot safely infer the implication
-- from the containment operator alone), so it cannot use the partial index and
-- falls back to a sequential scan regardless of table size.
--
-- The advisory-match query (findCandidatesWithMatchingIdentifiers) does not
-- filter on review_status, so a review_status-scoped partial predicate would
-- also be ineligible for the same reason.
--
-- Fix: replace the partial index with a full GIN index (no predicate). A full
-- GIN index on reference_ids is eligible for any @> containment query on this
-- column, regardless of the query's other WHERE conditions.
--
-- Replacement strategy:
--   Step 1: Create the new full index (IF NOT EXISTS — idempotent, re-runnable).
--   Step 2: Drop the original partial index (IF EXISTS — safe if already absent).
-- Both steps are inside a single migration transaction; the brief window where
-- both indexes co-exist is harmless. If this migration fails after Step 1 but
-- before Step 2, the new index exists and the old one remains — no data is lost;
-- re-running the migration drops the old index correctly.
--
-- No CONCURRENTLY: supabase db push (and the Supabase MCP apply_migration tool)
-- execute each migration file inside a transaction. CREATE INDEX CONCURRENTLY
-- cannot run inside a transaction. At personal-finance scale (hundreds of
-- candidates per user) a plain CREATE INDEX takes under a millisecond.
--
-- Rollback: drop the new index and recreate the original from migration 20261223000001.
--   DROP INDEX IF EXISTS gmail_financial_candidates_reference_ids_gin_idx;
--   CREATE INDEX IF NOT EXISTS gmail_financial_candidates_reference_ids_idx
--     ON public.gmail_financial_candidates USING gin(reference_ids jsonb_path_ops)
--     WHERE jsonb_array_length(reference_ids) > 0;
--
-- DO NOT APPLY to production without explicit authorization.
-- Apply via: supabase db push  OR  Supabase MCP apply_migration tool.

-- Step 1: Create the replacement full GIN index.
CREATE INDEX IF NOT EXISTS gmail_financial_candidates_reference_ids_gin_idx
  ON public.gmail_financial_candidates USING gin(reference_ids jsonb_path_ops);

-- Step 2: Remove the ineligible partial index.
DROP INDEX IF EXISTS gmail_financial_candidates_reference_ids_idx;
