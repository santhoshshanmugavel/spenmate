-- Row 12 — creation_source: track how each transaction was added.
--
-- Allows the transactions page to show a source badge ("Added by Gmail",
-- "Added manually") and filter by source. Currently two values are written:
--   'manual' — created through the web UI or confirm_command (default)
--   'gmail'  — accepted from Gmail Review (accept_gmail_candidate_atomic)
-- Future values ('import', 'mcp', 'spensa') can be added without schema change
-- as long as they satisfy the check constraint length ≤ 20.
--
-- ROLLBACK (always application-first):
--   1. Vercel instant rollback. Column stays but no UI shows it.
--   2. If column must be dropped after no data has been written:
--      ALTER TABLE public.transactions DROP COLUMN creation_source;

ALTER TABLE public.transactions
  ADD COLUMN creation_source text NOT NULL DEFAULT 'manual';

ALTER TABLE public.transactions
  ADD CONSTRAINT transactions_creation_source_check
  CHECK (creation_source IN ('manual', 'gmail', 'import', 'mcp', 'spensa'));

-- Partial index allows efficient filtering for non-default sources.
CREATE INDEX idx_transactions_creation_source
  ON public.transactions (user_id, creation_source)
  WHERE deleted_at IS NULL AND creation_source <> 'manual';

-- Grant column-level select to authenticated (table-level SELECT already granted).
-- INSERT/UPDATE columns already accessible via SECURITY DEFINER RPCs.
GRANT SELECT (creation_source) ON public.transactions TO authenticated;
