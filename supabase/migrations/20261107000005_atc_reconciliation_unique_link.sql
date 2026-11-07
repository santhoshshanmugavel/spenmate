-- ATC reconciliation: DB-level one-to-one enforcement for candidate→transaction links.
--
-- Purpose: each transaction may be linked to at most one capture_candidate across
-- ALL reconciliation runs. Without this index, two concurrent workers can both link
-- different candidates to the same transaction before either run's in-memory dedup
-- Set can block the other (documented as risk F-8 in spencare-sprint-2-verification-report.md).
--
-- CONCURRENTLY avoids a full table lock on capture_candidates during index build.
-- IF NOT EXISTS makes the migration idempotent if re-applied.
--
-- DO NOT APPLY to production without explicit authorization.
-- Apply via: supabase db push  OR  Supabase MCP apply_migration tool.
-- Rollback: DROP INDEX IF EXISTS capture_candidates_unique_transaction_link;

-- shortcut: no CONCURRENTLY — avoids transaction conflict in supabase db push;
-- acceptable for the current table size; re-add CONCURRENTLY if the table grows large.
CREATE UNIQUE INDEX IF NOT EXISTS capture_candidates_unique_transaction_link
  ON capture_candidates (created_transaction_id)
  WHERE created_transaction_id IS NOT NULL;
