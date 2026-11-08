-- Mobile idempotency keys for financial write operations
-- Prevents duplicate transactions if the client retries a POST after an OFreezer/network failure.
-- The client sends X-Idempotency-Key (UUID) on every POST/PATCH/PUT/DELETE; the server
-- must check this table before processing and return the cached response if the key is seen again.
--
-- Routes that MUST enforce this:
--   POST /api/mobile/transactions
--   POST /api/mobile/goals/contributions
--   POST /api/mobile/goals/withdrawals
--
-- DO NOT APPLY without authorization. Prepare only.

CREATE TABLE IF NOT EXISTS mobile_idempotency_keys (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  idempotency_key text NOT NULL,
  route           text NOT NULL,                      -- e.g. 'POST /api/mobile/transactions'
  response_status smallint NOT NULL,                  -- HTTP status code of the first response
  response_body   jsonb NOT NULL,                     -- cached response body
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL DEFAULT now() + interval '24 hours'
);

-- One key per user per route (key must be globally unique per user, not just per route)
CREATE UNIQUE INDEX IF NOT EXISTS mobile_idempotency_keys_user_key
  ON mobile_idempotency_keys (user_id, idempotency_key);

-- Fast expiry sweep
CREATE INDEX IF NOT EXISTS mobile_idempotency_keys_expires
  ON mobile_idempotency_keys (expires_at);

-- RLS: users can only read their own rows (server uses service-role for writes)
ALTER TABLE mobile_idempotency_keys ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users read own idempotency keys"
  ON mobile_idempotency_keys FOR SELECT
  USING (auth.uid() = user_id);

-- Nightly cleanup of expired keys (add to pg_cron after applying)
-- SELECT cron.schedule('mobile-idempotency-cleanup', '0 3 * * *',
--   $$DELETE FROM mobile_idempotency_keys WHERE expires_at < now()$$);

-- rollback: DROP TABLE IF EXISTS mobile_idempotency_keys;
