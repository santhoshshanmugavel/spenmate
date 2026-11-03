# Security Test Results

**Audit:** Spencare Phase-25 Enterprise Security Audit  
**Branch:** `claude/bold-goodall-y9bza8`  
**Date:** 2026-11-03

---

## Test Suite Summary

**Command:** `pnpm vitest run` (from `apps/web/`)  
**Result:** ✅ **1276 tests passed, 0 failed** across 110 test files

```
Test Files  110 passed (110)
     Tests  1276 passed (1276)
  Duration  69s
```

---

## New Security Tests Added This Engagement

### Telegram Webhook Authentication

**File:** `apps/web/app/api/telegram/webhook/route.test.ts`

| Test | Validates |
|------|-----------|
| Returns 401 when X-Telegram-Bot-Api-Secret-Token header is missing | Fail-closed: no secret → blocked |
| Returns 401 when wrong secret is sent | Wrong token → blocked |
| Returns 401 when TELEGRAM_WEBHOOK_SECRET env var is unset | No config → blocked (not open) |
| Returns 200 when correct secret header is present | Happy path works |

**Finding addressed:** P0-1 — Telegram webhook was fail-open.

---

### OAuth Dynamic Client Registration — Redirect URI Validation

**File:** `apps/web/app/oauth/register/route.test.ts`

| Test | Validates |
|------|-----------|
| Returns 201 for valid https:// redirect_uri | HTTPS allowed |
| Returns 201 for valid http://localhost redirect_uri | Localhost allowed |
| Returns 400 for javascript: scheme | XSS vector blocked |
| Returns 400 for data: scheme | XSS vector blocked |
| Returns 400 for http://evil.com scheme | Open redirect blocked |
| Returns 400 for malformed URI | Parse error handled |

**Finding addressed:** P1-3 — OAuth DCR accepted any URI scheme.

---

### Cross-User Isolation

**File:** `apps/web/app/api/mobile/__tests__/cross-user-isolation.test.ts`

Tests verify that User A's Bearer token cannot access, modify, or delete User B's resources.

| Test | Expected result |
|------|----------------|
| User A reads User B's transactions | Empty array (RLS) |
| User A reads User B's goals | Empty array (RLS) |
| User A reads User B's budgets | Empty array (RLS) |
| User A reads User B's accounts | Empty array (RLS) |
| User A reads User B's bills | Empty array (RLS) |
| User A updates User B's transaction | 404 (not_found from domain) |
| User A deletes User B's transaction | 404 (not_found from domain) |
| User A updates User B's account | 404 (not_found from domain) |
| User A archives User B's goal | 404 (not_found from domain) |
| User A updates User B's budget | 404 (not_found from domain) |
| User A marks paid User B's bill | 404 (not_found from domain) |

**Finding addressed:** Cross-tenant isolation verification.

---

## Existing Tests Fixed (Mock Gaps from Rate-Limiting Addition)

After adding `checkRateLimit` to all mobile `resolveUser()` functions, six pre-existing test files needed mock updates. All fixed:

| File | Fix |
|------|-----|
| `app/api/mobile/budgets/route.test.ts` | Added `checkRateLimit` + `RATE_LIMITS` to mock |
| `app/api/mobile/transactions/route.test.ts` | Added `checkRateLimit` + `RATE_LIMITS` + `.from()` chain to mock |
| `app/api/mobile/goals/route.test.ts` | Added `checkRateLimit` + `RATE_LIMITS` + `.from()` chain to mock |
| `app/api/mobile/dashboard/route.test.ts` | Added `checkRateLimit` + `RATE_LIMITS` to mock |
| `app/api/mobile/upcoming/route.test.ts` | Added `checkRateLimit`, re-applied in `beforeEach` after `vi.resetAllMocks()` |
| `app/api/mobile/commitments/route.test.ts` | Added `checkRateLimit`, re-applied in `beforeEach` after `vi.resetAllMocks()` |
| `app/api/mobile/goals/contributions/route.test.ts` | Added `checkRateLimit` + `RATE_LIMITS` to mock |

---

## TypeScript Check

**Command:** `pnpm typecheck` (from repo root)  
**Result:** ✅ No type errors (post-remediation TypeScript fixes committed in `9964c58`)

---

## Lint Check

**Command:** `pnpm lint` (from `apps/web/`)  
**Result:** ✅ No ESLint errors

---

## Security Findings Regression Summary

| Finding | Test | Result |
|---------|------|--------|
| P0-1 Telegram webhook fail-open | `telegram/webhook/route.test.ts` | ✅ Fixed + tested |
| P1-3 OAuth open redirect | `oauth/register/route.test.ts` | ✅ Fixed + tested |
| P1-2 Missing mobile rate limits | All `route.test.ts` files return 429 on rate limit | ✅ Fixed (rate limit mock validates path) |
| P1-4 Dashboard privacy mode | `dashboard/route.test.ts` `privacyMode: true` test | ✅ Fixed |
| Cross-tenant read | `cross-user-isolation.test.ts` | ✅ All reads return empty |
| Cross-tenant write | `cross-user-isolation.test.ts` | ✅ All writes return 404 |

---

## Notes

- P0-2 (anon auth bypass on RPCs) is a database migration — not testable via the web app test suite. Verified by code review of the migration SQL.
- P2-1 (email logged), P2-2 (service key logged) are code changes with no dedicated test (logging is difficult to unit-test in Next.js; the fix is verified by code review).
- P3-1 (MIME validation), P3-2 (filename sanitisation) are accepted risks documented in `VULNERABILITY_REMEDIATION.md`.
