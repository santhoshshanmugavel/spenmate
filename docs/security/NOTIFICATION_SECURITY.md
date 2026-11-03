# Notification Security

**Audit:** Spencare Phase-25 Enterprise Security Audit  
**Date:** 2026-11-03

---

## Delivery Channels

| Channel | Auth mechanism | Status |
|---------|---------------|--------|
| In-app (bell icon) | Supabase Auth session (RLS) | ✅ Active |
| Telegram | Bot webhook + `TELEGRAM_WEBHOOK_SECRET` | ✅ Active |
| Email (Resend) | `RESEND_API_KEY` | ⚠️ Disabled (`EMAIL_CHANNEL_ENABLED=false`) |
| Slack | Schema defined, not implemented | ❌ Not active |

---

## In-App Notifications

Stored in `notifications` and `notification_deliveries` tables. Both have RLS enabled:

```sql
-- notifications: user can only read their own
USING (user_id = auth.uid())

-- notification_deliveries: linked via notification_id
USING (notification_id IN (
  SELECT id FROM notifications WHERE user_id = auth.uid()
))
```

**Status:** ✅ Isolated per user

---

## Telegram Channel

### Bot Authentication

Incoming webhook requests are validated with `X-Telegram-Bot-Api-Secret-Token`:

```typescript
const secret = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
if (!secret || secret !== process.env.TELEGRAM_WEBHOOK_SECRET) 
  return Response.json({}, { status: 401 });
```

**Post-remediation:** Fail-closed — requests without the header or with wrong secret return 401. Previously fail-open (P0-1 finding).

### User Linking

Users connect their Telegram account via a one-time deep link generated in Settings → Notifications. The link contains a short-lived token stored in `telegram_link_tokens` that maps to the user's `channel_connections` record.

**Security properties:**
- Link tokens are single-use and expire  
- `channel_connections.encrypted_credentials` stores the Telegram chat ID encrypted at rest  
- Outbound messages via `TELEGRAM_BOT_TOKEN` (server-only, never NEXT_PUBLIC_)  

### Message Content

Telegram messages use HTML formatting (bold, links). The message composer (`packages/domain/application/notifications/messageComposer.ts`) generates Spensa-voiced text. Financial amounts are included in notifications — this is intentional (notifications are consent-based).

**Privacy Mode:** Does NOT suppress notification amounts (by design — users opt in to receiving these notifications to their devices).

---

## Notification Engine Security

### Deduplication

All notifications have a `dedupe_key` with a unique index. Double-delivery is impossible at the database layer even if the engine is called twice:

```sql
INSERT INTO notifications (dedupe_key, ...)
ON CONFLICT (dedupe_key) DO NOTHING
```

Example daily summary key: `daily_summary:{userId}:{localDate}`

### Ownership Check

`deliverNotification()` always receives a `userId` parameter and all queries are scoped to that user. There is no path to deliver a notification to the wrong user.

### Quiet Hours

Notification preferences include quiet hours (per user, per channel). The engine respects these before dispatching to external channels — no messages sent between 23:00 and 07:00 (configurable).

---

## Cron Security

Daily summary is triggered by pg_cron reading `supabase_cron_secret` from Supabase Vault at runtime:

```sql
SELECT vault.decrypted_secrets WHERE name = 'supabase_cron_secret'
```

The secret is never in migration SQL. The endpoint validates:

```typescript
const incomingSecret = authHeader?.replace("Bearer ", "");
if (incomingSecret !== process.env.SUPABASE_CRON_SECRET) return 401;
```

### Force Mode

`POST /api/cron/daily-summary` with `{ "force": true, "userId": "..." }` bypasses the hour check for testing. This path also validates the cron secret — unauthorized callers cannot force-send summaries.

---

## Notification Preference Controls

Users can disable:
- Individual event types (budget alerts, bill reminders, etc.)  
- Entire channels (Telegram, email)  
- Quiet hours  

These preferences are stored in `notification_preferences` table with RLS (`user_id = auth.uid()`).

---

## Security Properties Summary

| Property | Status |
|----------|--------|
| Telegram webhook fail-closed (post-remediation) | ✅ |
| In-app notifications isolated by RLS | ✅ |
| Telegram credentials encrypted at rest | ✅ |
| Bot token never exposed client-side | ✅ |
| Deduplication via unique DB index | ✅ |
| Cron endpoints require shared secret | ✅ |
| pg_cron secret in Vault (not SQL) | ✅ |
| User link tokens single-use + expiring | ✅ |
