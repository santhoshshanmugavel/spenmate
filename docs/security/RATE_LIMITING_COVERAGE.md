# Rate Limiting Coverage

**Audit:** Spencare Phase-25 Enterprise Security Audit  
**Date:** 2026-11-03

---

## Overview

Rate limiting is implemented as a PostgreSQL-backed per-user token bucket. The `checkRateLimit` function in `@spencare/domain-application` increments a counter in `rate_limit_requests` and returns `false` (rate limited) when the count exceeds the configured window maximum.

---

## Rate Limit Tiers

| Tier constant | Max requests | Window | Applied to |
|---------------|-------------|--------|------------|
| `RATE_LIMITS.MOBILE_DATA` | 300 | 60 s | All `/api/mobile/*` endpoints |
| `RATE_LIMITS.SPENSA_CHAT` | 60 | 60 s | `/api/spensa/chat` |
| `RATE_LIMITS.MCP_REQUEST` | 30 | 60 s | `/api/mcp` |
| `RATE_LIMITS.AUTH` | 10 | 60 s | `/api/mobile/auth/*` |

---

## Endpoint Coverage (post-remediation)

### Mobile API — `/api/mobile/*`

All 15 mobile route files now call `checkRateLimit` in `resolveUser()` before handling any request. Key added: `` `mobile_data:${userId}` ``.

| Endpoint | Rate limit key | Tier | Status |
|----------|---------------|------|--------|
| `/api/mobile/transactions` | `mobile_data:<uid>` | MOBILE_DATA | ✅ |
| `/api/mobile/accounts` | `mobile_data:<uid>` | MOBILE_DATA | ✅ |
| `/api/mobile/goals` | `mobile_data:<uid>` | MOBILE_DATA | ✅ |
| `/api/mobile/goals/contributions` | `mobile_data:<uid>` | MOBILE_DATA | ✅ |
| `/api/mobile/goals/withdrawals` | `mobile_data:<uid>` | MOBILE_DATA | ✅ |
| `/api/mobile/budgets` | `mobile_data:<uid>` | MOBILE_DATA | ✅ |
| `/api/mobile/bills` | `mobile_data:<uid>` | MOBILE_DATA | ✅ |
| `/api/mobile/commitments` | `mobile_data:<uid>` | MOBILE_DATA | ✅ |
| `/api/mobile/upcoming` | `mobile_data:<uid>` | MOBILE_DATA | ✅ |
| `/api/mobile/dashboard` | `mobile_data:<uid>` | MOBILE_DATA | ✅ |
| `/api/mobile/categories` | `mobile_data:<uid>` | MOBILE_DATA | ✅ |
| `/api/mobile/profile/me` | `mobile_data:<uid>` | MOBILE_DATA | ✅ |
| `/api/mobile/profile/privacy-mode` | `mobile_data:<uid>` | MOBILE_DATA | ✅ |
| `/api/mobile/onboarding` | `mobile_data:<uid>` | MOBILE_DATA | ✅ |
| `/api/mobile/vehicles` | `mobile_data:<uid>` | MOBILE_DATA | ✅ |

### Authentication — `/api/mobile/auth/*`

| Endpoint | Rate limit key | Tier | Status |
|----------|---------------|------|--------|
| `/api/mobile/auth/login` | `auth:<ip>` | AUTH | ✅ |
| `/api/mobile/auth/register` | `auth:<ip>` | AUTH | ✅ |
| `/api/mobile/auth/change-password` | `auth:<uid>` | AUTH | ✅ |
| `/api/mobile/auth/verify-otp` | `auth:<uid>` | AUTH | ✅ |

### AI / MCP

| Endpoint | Rate limit key | Tier | Status |
|----------|---------------|------|--------|
| `/api/spensa/chat` | `spensa_chat:<uid>` | SPENSA_CHAT | ✅ |
| `/api/mcp` | `mcp_request:<uid>` | MCP_REQUEST | ✅ |

### Cron Jobs

Cron endpoints are protected by a shared secret (`CRON_SECRET` / `SUPABASE_CRON_SECRET`), not per-user rate limiting. This is appropriate — they are not user-facing.

---

## Implementation Details

### Fail-Open Safety

All `checkRateLimit` calls use `.catch(() => true)` — if the rate-limit DB query fails, the request is **allowed through** rather than blocked. This is a deliberate availability-over-security trade-off: a DB outage should not lock all users out. The catch value `true` means "not rate limited" (allow).

### Rate Limit Key Scoping

- **Mobile endpoints:** keyed per-user (`mobile_data:<userId>`). All 15 mobile endpoints share one bucket per user. This prevents an individual user from hammering the API but allows the aggregate user base to use the system freely.
- **Auth endpoints:** keyed per-IP for unauthenticated attempts, per-user once authenticated.
- **Spensa chat / MCP:** keyed per-user with tighter limits to protect AI provider quota.

### IP Extraction (MCP)

Post-remediation: only the **last** hop of `X-Forwarded-For` is used as the IP key, preventing client-controlled spoofing of the rate-limit bucket.

### Bucket Cleanup

Rate-limit rows (`rate_limit_requests`) are never reaped. This is a known P3 finding. Rows accumulate at ~1 row per user per rate-window; at 1,000 users × 24 windows/day the table grows ~24,000 rows/day. Recommend adding a `pg_cron` daily cleanup job.

---

## Response Codes

All rate-limited responses return:

```json
HTTP 429 Too Many Requests
{ "error": "Too many requests. Try again later." }
```
