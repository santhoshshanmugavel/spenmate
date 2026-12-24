-- Gmail candidate acceptance idempotency: DB-level one-to-one enforcement.
--
-- Ensures each transaction may be linked to at most one gmail_financial_candidate.
-- Pattern matches capture_candidates_unique_transaction_link (20261107000005).
--
-- Without this index, two different candidates could both record the same
-- created_transaction_id (e.g. from application-layer retry confusion). The unique
-- partial index prevents it at the database level.
--
-- DO NOT APPLY to production without explicit authorization.
-- Apply via: supabase db push  OR  Supabase MCP apply_migration tool.

CREATE UNIQUE INDEX IF NOT EXISTS gmail_financial_candidates_unique_transaction_link
  ON gmail_financial_candidates (created_transaction_id)
  WHERE created_transaction_id IS NOT NULL;
