-- Gmail candidate acceptance lock — concurrent duplicate-transaction prevention.
--
-- Problem: two concurrent acceptance requests both read a pending candidate with
-- acceptance_locked_at NULL, both call create_transaction, and both write separate
-- transaction rows before either can update the candidate status. The existing
-- created_transaction_id idempotency check (20261221000002) only prevents retries
-- after a partial failure; it cannot stop two requests that are both in-flight
-- simultaneously.
--
-- Solution: an acceptance_locked_at timestamp column acts as a durable per-row
-- mutex. The application updates this column atomically with
--
--   UPDATE gmail_financial_candidates
--     SET acceptance_locked_at = NOW()
--     WHERE id = ? AND user_id = ? AND review_status = 'pending'
--       AND (acceptance_locked_at IS NULL
--            OR acceptance_locked_at < NOW() - INTERVAL '90 seconds')
--   RETURNING id
--
-- PostgreSQL serializes concurrent UPDATE statements on the same row (row-level
-- exclusive lock). The second concurrent UPDATE finds acceptance_locked_at already
-- set and updates 0 rows — it cannot proceed to create_transaction. The 90-second
-- TTL auto-releases locks left by crashed processes.
--
-- DO NOT APPLY to production without explicit authorization.
-- Apply via: supabase db push  OR  Supabase MCP apply_migration tool.

ALTER TABLE gmail_financial_candidates
  ADD COLUMN acceptance_locked_at TIMESTAMPTZ;

-- Index for efficient expired-lock queries (TTL releases).
CREATE INDEX IF NOT EXISTS gmail_financial_candidates_acceptance_lock_idx
  ON gmail_financial_candidates (acceptance_locked_at)
  WHERE acceptance_locked_at IS NOT NULL;
