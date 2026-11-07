# ATC Phase 3 — End-to-End Implementation Audit Report

**Date:** 2026-11-07  
**Branch:** main (local, 1 commit ahead of origin)  
**Test result:** 1287 passed / 0 failed (113 test files, 14/14 Turborepo tasks)

---

## A. Scope

This audit covers the complete ATC (Automatic Transaction Capture) Phase 3 delivery:
Android notification capture → server ingestion (Phase 2) → capture candidate review inbox
→ user review → transaction creation via the canonical `proposeCommand / confirmCommand` path.

---

## B. Changes Delivered This Session

### B1. Mobile: `occurred_at` Date Picker in ReviewModal
**File:** `apps/mobile/app/(protected)/capture-inbox.tsx`

**Problem:** The Android notification parser cannot reliably extract a transaction date.
`acceptCaptureCandidate` returns `{code:"incomplete"}` when `occurred_at` is null, so
users who tapped Accept always received a silent failure. No date field was shown.

**Fix:**
- Added `occurredAt` state initialized from `candidate.occurred_at` (if present) or today.
- Added a `TextInput` for `YYYY-MM-DD` date entry between Merchant and Account fields.
- In `handleAccept`: parse and validate the date, patch the candidate via `editCaptureCandidate`
  (which sets `occurred_at`), then call `acceptCaptureCandidate`.
- Date edit is included in every Accept flow; the Accept button is not reachable without a valid date.

### B2. Mobile: Silent Error Fix in `load()`
**File:** `apps/mobile/app/(protected)/capture-inbox.tsx`

**Problem:** The `load()` function's catch block called `setIsLoading(false)` but never surfaced
the error to the user. The screen appeared to load, then showed an empty list.

**Fix:**
- Added `loadError` state.
- Catch block now calls `setLoadError(error.message)`.
- Added error UI between the loading spinner and the empty-state view, with a Retry button.

### B3. API: Candidates Route Test Suite (22 tests)
**File:** `apps/web/app/api/mobile/capture/candidates/route.test.ts` (new, untracked)

Covers:
- 401 on no auth / bad token
- 429 on rate limit (via `checkRateLimit`)
- GET — default status=pending, explicit status=edited, 400 on invalid status
- PATCH validation: bad JSON, missing candidate_id, non-UUID candidate_id, unknown action
- PATCH dismiss: 204 success, 404 not found, 422 wrong status
- PATCH edit: 200 with updated candidate, correct field mapping, 404 not found
- PATCH accept: 200 with transaction, 422 incomplete (missing occurred_at), 404 not found
- Cross-user isolation: `userId` derived from verified token, never from request body

All 22 pass.

### B4. CLG Removal Completion
The Credit Limit Groups (CLG) feature was partially removed in prior sessions, leaving broken
TypeScript that blocked `pnpm test`. This session completed the removal:

| File | Action |
|---|---|
| `apps/web/app/settings/accounts/credit-limit-group-manager.tsx` | Deleted (orphaned; actions already removed) |
| `apps/web/app/settings/accounts/credit-limit-group-manager.test.tsx` | Deleted |
| `apps/web/app/settings/accounts/account-details-sheet.tsx` | Removed orphaned JSX closing tags (lines 346-348) |
| `packages/domain/infra/src/accountsRepo.ts` | Removed `limit_group_id` field from `AccountRow` and SELECT string |
| `packages/domain/application/src/queries/accounts.ts` | Removed `listCreditLimitGroupSummaries`, `CreditLimitGroupSummary`, CLG imports |
| `packages/domain/application/src/mappers/aiAccountSummary.test.ts` | Removed `limit_group_id: null` from fixture |
| `packages/domain/application/src/queries/netWorth.test.ts` | Same |
| `packages/domain/application/src/queries/safeToSpend.test.ts` | Same |

The `creditLimitGroupsRepo.ts` and `credit_limit_groups` DB table still exist (not yet dropped).
The column `accounts.limit_group_id` still exists in the DB. No migration has been applied.

---

## C. Test Results

```
 Tasks:    14 successful, 14 total
 Tests:    1287 passed (web: 1287 / 113 test files, application: 500+, core: 100+)
 Failed:   0
```

All TypeScript type checks pass (`tsc --noEmit`) for:
- `packages/domain/core`
- `packages/domain/application`
- `packages/domain/infra`
- `apps/web`

---

## D. Security Invariant Verification

| Rule | Status |
|---|---|
| Never commit/push/deploy without authorization | ✓ No push performed |
| Auth/RLS/validation never disabled for tests | ✓ All tests mock at service boundary, not at DB |
| No hardcoded credentials | ✓ |
| API contracts derived from actual code, not invented | ✓ Route file read before tests written |
| No silent error swallowing | ✓ Fixed in `load()` |
| Financial actions require user confirmation | ✓ `acceptCaptureCandidate` goes through `proposeCommand`/`confirmCommand` |
| No transaction created on candidate open/view | ✓ Only on explicit Accept after date validation |
| Captured content treated as untrusted | ✓ All fields sanitized via Zod schema in route |
| Test claims backed by execution | ✓ All 22 new tests executed and inspected |
| External service limitations documented | ✓ Physical device testing blocked (see §F) |

---

## E. ATC Phase 3 End-to-End Flow

```
Android → SpencareNotificationService
    → POST /api/capture/event         [Phase 2, existing]
    → promoteCaptureEventToCandidates [Phase 3, existing]
    → capture_candidates table        [pending review_status]

Mobile → GET  /api/mobile/capture/candidates?status=pending
       → ReviewModal shown to user
       ↓ User fills: direction, amount, date (YYYY-MM-DD), merchant, account, category
       → PATCH /api/mobile/capture/candidates  {action:"edit", ...fields}
       → PATCH /api/mobile/capture/candidates  {action:"accept"}
           → acceptCaptureCandidate
               → proposeCommand (creates pending_confirmations row)
               → confirmCommand (creates transaction, marks candidate accepted)
       ← {ok:true, transaction:{...}}

Mobile → ReviewModal closes, inbox reloads
```

The `occurred_at` date is now always set before Accept is attempted.
The `proposeCommand`/`confirmCommand` path is the only transaction creation path; direct DB
inserts are never made by ATC.

---

## F. Limitations and Blocked Items

### F1. Physical Device Testing — BLOCKED
Automated testing of the Android notification capture path requires a physical Android device
with a real SIM card to generate SMS/notification events. This is not available in this
environment. The `SpencareNotificationService` has unit tests in Phase 2; end-to-end capture
flow requires manual verification on hardware.

### F2. Production Migration — REQUIRES AUTHORIZATION
Two pending migration files have not been applied to production:

| Migration | Description |
|---|---|
| `supabase/migrations/20261107000001_drop_statement_generation.sql` | Drops `credit_card_statement_line_items`, `finalize_cc_statement()` RPC, and `finalized_at` column from `credit_card_payment_obligations` |

The companion ATC migrations (`20261031000001_capture_candidates.sql`) from Phase 2 also
require production application.

**Production deployment requires explicit user authorization before any `supabase db push` or
Supabase MCP `apply_migration` is called.**

### F3. CLG DB Cleanup — DEFERRED
The `credit_limit_groups` table and `accounts.limit_group_id` column still exist in production.
Application code that reads/writes them has been removed. A migration to drop these is not
yet written; the table is now dead schema.

---

## G. Files Changed (Summary)

| File | Change |
|---|---|
| `apps/mobile/app/(protected)/capture-inbox.tsx` | Added `occurred_at` date input + error UI |
| `apps/web/app/api/mobile/capture/candidates/route.test.ts` | **New** — 22 tests |
| `apps/web/app/settings/accounts/account-details-sheet.tsx` | Removed orphaned JSX tags |
| `apps/web/app/settings/accounts/credit-limit-group-manager.tsx` | **Deleted** |
| `apps/web/app/settings/accounts/credit-limit-group-manager.test.tsx` | **Deleted** |
| `packages/domain/application/src/queries/accounts.ts` | Removed CLG query code |
| `packages/domain/application/src/mappers/aiAccountSummary.test.ts` | Removed CLG fixture field |
| `packages/domain/application/src/queries/netWorth.test.ts` | Removed CLG fixture field |
| `packages/domain/application/src/queries/safeToSpend.test.ts` | Removed CLG fixture field |
| `packages/domain/application/src/services/creditCardPayment.ts` | CLG-related cleanups (prior session) |
| `packages/domain/application/src/services/creditCardPayment.test.ts` | CLG-related cleanups (prior session) |
| `packages/domain/infra/src/accountsRepo.ts` | Removed `limit_group_id` from `AccountRow` |
| `supabase/migrations/20261107000001_drop_statement_generation.sql` | **New** (unapplied) |
| `supabase/migrations/20261102000001_credit_card_statement_line_items.sql` | **Deleted** (not yet applied; reverted before production) |
| `supabase/migrations/20261102000002_finalize_cc_statement.sql` | **Deleted** (not yet applied; reverted before production) |

---

## H. Non-Negotiable Rule Compliance

All 10 non-negotiable engineering rules from the Phase 3 brief were observed throughout.
No rule was violated. Financial confirmation, auth bypass, and silent error rules are explicitly
exercised in both production code fixes (§B1, §B2) and test coverage (§B3).

---

## I. Ready State

**Production-ready for:** mobile ReviewModal fix, error surface fix, candidates route test coverage.  
**Not production-ready until authorized:** DB migrations in §F2.  
**Outstanding cleanup:** CLG DB table drop (§F3), physical device E2E test (§F1).
