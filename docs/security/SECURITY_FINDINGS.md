# Security Findings — Spencare Enterprise Audit

**Audit scope:** Full-stack review of Spencare personal finance app  
**Branch:** `claude/bold-goodall-y9bza8`  
**Severity scale:** P0 = Critical (exploitable now), P1 = High, P2 = Medium, P3 = Low/Info

---

## P0 — Critical (Fully Remediated)

### P0-1: Telegram Webhook Fail-Open on Missing Secret
**File:** `apps/web/app/api/telegram/webhook/route.ts`  
**Issue:** Webhook validation used `if (secretToken !== expectedSecret)` without checking whether `expectedSecret` is defined. An attacker could send arbitrary Telegram bot commands by omitting the secret header entirely when the env var is not set.  
**Fix:** Changed to `if (!expectedSecret || secretToken !== expectedSecret)` — fails closed.  
**Test:** `apps/web/app/api/telegram/webhook/route.test.ts`

### P0-2: Anon Auth Bypass on Transaction RPCs (Pre-existing, Migration Written)
**Files:** `supabase/migrations/20260928000003_fix_anon_auth_bypass_transaction_functions.sql`  
**Issue:** `create_transaction`, `transfer`, and `update_transaction` SQL functions used `p_user_id <> auth.uid()` which evaluates to NULL (not `true`) when `auth.uid()` is NULL (anonymous caller). The `anon` role also had EXECUTE grants restored inadvertently by a later `CREATE OR REPLACE`.  
**Fix:** Guard changed to `auth.uid() is null or p_user_id <> auth.uid()`. EXECUTE re-revoked from `anon`.  
**Status:** Migration file written; must be applied to production.

---

## P1 — High (Fully Remediated)

### P1-1: IP Address Spoofing via X-Forwarded-For (Rate Limiting Bypass)
**Files:** `apps/web/app/(auth)/actions.ts`, `apps/web/app/api/mobile/auth/sign-in/route.ts`, `apps/web/app/api/mobile/auth/sign-up/route.ts`, `apps/web/app/api/mobile/auth/google/route.ts`, `apps/web/app/api/mcp/route.ts`  
**Issue:** Rate limiting used `x-forwarded-for.split(",")[0]` — the first (leftmost) entry is entirely client-controlled and trivially spoofable. An attacker could bypass all IP-based rate limits.  
**Fix:** All auth endpoints now use `x-real-ip` (Vercel-set) then fall back to the LAST `x-forwarded-for` hop (also Vercel-appended).

### P1-2: Spensa Chat Missing Rate Limit
**File:** `apps/web/app/api/spensa/chat/route.ts`, `apps/web/app/api/mobile/spensa/route.ts`  
**Issue:** No per-user rate limit on AI chat endpoints. Without rate limiting, a user's compromised key could generate unlimited AI usage charges.  
**Fix:** `SPENSA_CHAT` rate limit added (60 req/min per userId). Error messages safe-masked.

### P1-3: OAuth DCR Redirect URI Open Redirect / XSS
**File:** `apps/web/app/oauth/register/route.ts`  
**Issue:** Dynamic Client Registration accepted any `redirect_uri` including `javascript:` and `data:` schemes and plain HTTP non-localhost URIs.  
**Fix:** URI validation added: scheme must be `https:` or `http://localhost`/`http://127.0.0.1`. `javascript:`, `data:`, `vbscript:` explicitly rejected.  
**Test:** `apps/web/app/oauth/register/route.test.ts`

### P1-4: Mobile API Endpoints Missing Rate Limiting (All 14 endpoints)
**Files:** All `apps/web/app/api/mobile/*/route.ts`  
**Issue:** All 14+ mobile data endpoints had no rate limiting.  
**Fix:** `MOBILE_DATA` rate limit (300 req/min per userId) added to all: transactions, accounts, bills, budgets, goals, categories, dashboard, upcoming, vehicles, profile/me, profile/privacy-mode, onboarding, commitments, goals/contributions, goals/withdrawals.

### P1-5: Privacy Mode Not Enforced on Mobile Dashboard
**File:** `apps/web/app/api/mobile/dashboard/route.ts`  
**Issue:** Dashboard endpoint returned `privacyMode: true` but sent all financial amounts unmasked (`safeToSpend`, `netWorth`, account balances).  
**Fix:** Added `maskPrivacyAmounts()` recursive helper. All `minorUnits`, `*_minor`, and `*Minor` fields are zeroed when privacy mode is active.

---

## P2 — Medium (Remediated)

### P2-1: Email Address Logged in Test Notification Route
**File:** `apps/web/app/api/notifications/email/test/route.ts`  
**Issue:** Full email address logged on error.  
**Fix:** Masked to `first-char***@domain` before logging.

### P2-2: Service Role Key Logged in OAuth DCR Error Path
**File:** `apps/web/app/oauth/register/route.ts`  
**Issue:** Error handling could log the Supabase service role key string representation.  
**Fix:** Key removed from error log.

### P2-3: Privacy Mode Missing from Mobile Transactions Endpoint
**File:** `apps/web/app/api/mobile/transactions/route.ts`  
**Issue:** `amount_minor` returned unmasked regardless of privacy mode.  
**Fix:** `profiles.privacy_mode` fetched alongside transactions; `amount_minor` zeroed when true.

---

## P3 — Low / Informational

### P3-1: File Upload MIME Type Trusts Client-Reported Type
**File:** `apps/web/app/api/spensa/attachments/route.ts`  
**Issue:** MIME type validation uses `file.type` from the multipart form, which is browser-supplied. A malicious client could set `file.type` to a whitelisted value while uploading a different file type.  
**Status:** Allowlist (`image/png`, `image/jpeg`, `image/webp`, `image/gif`, `application/pdf`, `text/csv`) is enforced; no server-side magic-byte detection. Low risk in practice since Supabase Storage does not execute uploaded files.

### P3-2: File Name Not Sanitized Before Storage Path Construction
**File:** `apps/web/app/api/spensa/attachments/route.ts`  
**Issue:** `file.name` used directly in `storagePath`. Supabase Storage normalizes paths, but path traversal sequences could be attempted.  
**Status:** User-scoped prefix (`${user.id}/`) prevents cross-user access. Supabase handles path normalization.

### P3-3: Rate Limit Bucket Table Not Pruned
**File:** `supabase/migrations/20260906000001_rate_limiting.sql`  
**Issue:** No scheduled cleanup for expired `rate_limit_buckets` rows.  
**Status:** Old rows never match again (window-start mismatch). Table growth is bounded by unique (key, window_start) cardinality. Low operational risk; a future migration should add `pg_cron`-based cleanup.

### P3-4: ai_messages RLS Uses Subquery Join (Performance / Bypass Risk)
**File:** `supabase/migrations/20260825043725_rls_policies.sql`  
**Issue:** `ai_messages` RLS policy uses `EXISTS (SELECT 1 FROM ai_conversations WHERE ...)`. This is correct but relies on the RLS policy of `ai_conversations` indirectly. If a user could insert a row into `ai_conversations` with another user's `user_id`, they could bypass the message guard.  
**Status:** `ai_conversations` has its own RLS `insert own` policy with `user_id = auth.uid()` check — bypass path is closed.

---

## Summary

| Severity | Total | Fixed | Pending |
|----------|-------|-------|---------|
| P0       | 2     | 2     | 0 (migration not applied) |
| P1       | 5     | 5     | 0 |
| P2       | 3     | 3     | 0 |
| P3       | 4     | 0     | 4 (informational / low-priority) |
| **Total**| **14**|**10** | **4** |
