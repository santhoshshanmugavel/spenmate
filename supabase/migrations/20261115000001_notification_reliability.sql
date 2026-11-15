-- ============================================================
-- Notification reliability, privacy and UX release (Phase 8)
-- 2026-11-15
-- ============================================================
--
-- 1. Fix notification_preferences unique index so PostgREST upsert works.
--    The old index used coalesce(event_type, ''), which is an expression
--    index that PostgREST cannot reference by column name, causing error
--    42P10 on every upsert.  Replace with a NULLS NOT DISTINCT unique index
--    so NULL event_type rows are treated as equal (Postgres 15+).
--
-- 2. Email defaults OFF: insert a global email=false preference for every
--    existing user who does not already have one.  New users get the same
--    treatment from the application-layer default (isChannelEnabled returns
--    false for email when no row exists).
--
-- 3. Slack backfill: users who have a connected Slack workspace should
--    receive Slack notifications without needing a separate preference row
--    (mirrors the Telegram backfill in 20260919000008).  The Slack channel
--    default is now ON in application code, but backfill any users who
--    already have an active connection so their preferences are explicit.
-- ============================================================

-- ── 1. Fix unique index ───────────────────────────────────────────────────────

DROP INDEX IF EXISTS notification_preferences_unique_idx;

-- NULLS NOT DISTINCT: two rows with event_type IS NULL conflict with each other.
-- PostgREST can resolve the conflict target by (user_id, channel, event_type).
CREATE UNIQUE INDEX notification_preferences_unique_idx
  ON notification_preferences (user_id, channel, event_type)
  NULLS NOT DISTINCT;

-- ── 2. Email opt-out for all existing users ───────────────────────────────────
-- Insert email=false for every user in profiles who has no global email row.
-- This is safe: it does not touch users who have already explicitly opted in
-- (they would already have an enabled=true row, which excludes them from this
-- INSERT via the NOT EXISTS guard).

INSERT INTO notification_preferences (user_id, channel, event_type, enabled)
SELECT
  p.user_id,
  'email'::notification_channel,
  null::text,
  false
FROM profiles p
WHERE p.user_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM notification_preferences np
    WHERE np.user_id = p.user_id
      AND np.channel = 'email'
      AND np.event_type IS NULL
  )
ON CONFLICT (user_id, channel, event_type) WHERE event_type IS NULL DO NOTHING;

-- ── 3. Slack preference backfill for connected users ─────────────────────────
-- Mirror the Telegram backfill: any user with an active Slack channel_connection
-- gets an explicit enabled=true row so their intent is recorded in the DB.

INSERT INTO notification_preferences (user_id, channel, event_type, enabled)
SELECT
  cc.user_id,
  'slack'::notification_channel,
  null::text,
  true
FROM channel_connections cc
WHERE cc.channel = 'slack'
  AND cc.status = 'connected'
  AND NOT EXISTS (
    SELECT 1
    FROM notification_preferences np
    WHERE np.user_id = cc.user_id
      AND np.channel = 'slack'
      AND np.event_type IS NULL
  )
ON CONFLICT (user_id, channel, event_type) WHERE event_type IS NULL DO NOTHING;
