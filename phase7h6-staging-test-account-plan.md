# Phase 7H.6 — Deliverable 5: Staging-Only Test Account Creation Plan

> This plan is PREPARED but NOT EXECUTED.  
> No test accounts have been created. No production writes.  
> Date: 2026-11-14

---

## Precondition Gate

**STOP.** This plan MUST NOT be executed against `wjaxxoselhlbjrtuhqlq` (production) without the explicit authorizations listed in `phase7h6-authorization-requirements.md` Path B.

The correct execution target is a NEW staging project provisioned per Path A.

---

## Target Environment

| Requirement | Current State | Required Before Execution |
|---|---|---|
| Staging Supabase project exists | ❌ Not created | Create `spencare-staging` or equivalent |
| All 115 migrations applied to staging | ❌ N/A | `npx supabase db push --remote` targeting staging ref |
| Staging ref in `.env.staging.local` | ❌ Not configured | Configure separate env file |
| Staging Vercel preview exists | ❌ Not configured | Deploy preview pointing to staging DB |
| P0 snapshot of staging DB taken | ❌ N/A | Take via Supabase dashboard before test account writes |

---

## Test Account Matrix (A1–A9)

All test accounts belong to a **single test user** (`staging-test@spencare.test` or equivalent), isolated from real users. The user must NOT have an existing account in the staging project before executing.

### A1 — Single-date model, full payment

| Field | Value |
|---|---|
| Account name | Test-CC-A1-SingleDate |
| Type | credit_card |
| payment_due_day | 10 |
| statement_close_day | NULL (single-date model) |
| Purpose | B1 billing period, PA1 full payment, I3–I5 trigger tests |

### A2 — Single-date model, partial payment

| Field | Value |
|---|---|
| Account name | Test-CC-A2-Partial |
| Type | credit_card |
| payment_due_day | 10 |
| statement_close_day | NULL |
| Purpose | PA2 partial payment test |

### A3 — Single-date model, overdue notification suppression

| Field | Value |
|---|---|
| Account name | Test-CC-A3-Notify |
| Type | credit_card |
| payment_due_day | 10 |
| statement_close_day | NULL |
| Purpose | AH8 notification suppression after full payment |

### A4 — Advance payment auto-allocation

| Field | Value |
|---|---|
| Account name | Test-CC-A4-Advance |
| Type | credit_card |
| payment_due_day | 10 |
| statement_close_day | NULL |
| Purpose | PA3 advance payment auto-allocation to next obligation |

### A5 — Reversal

| Field | Value |
|---|---|
| Account name | Test-CC-A5-Reversal |
| Type | credit_card |
| payment_due_day | 10 |
| statement_close_day | NULL |
| Purpose | PA5 reversal resets paid_minor |

### A6 — Two-date model (close < due, no shift)

| Field | Value |
|---|---|
| Account name | Test-CC-A6-TwoDate-NoShift |
| Type | credit_card |
| payment_due_day | 25 |
| statement_close_day | 20 |
| Purpose | B2 two-date model (20th close, 25th due — same month, no shift); I6 due_date freeze test |

### A7 — Two-date model (close > due, next-month shift)

| Field | Value |
|---|---|
| Account name | Test-CC-A7-TwoDate-Shift |
| Type | credit_card |
| payment_due_day | 5 |
| statement_close_day | 20 |
| Purpose | B3 close=20, due=5 → due shifts to next month; B5 year boundary (Dec→Jan) |

### A8a — External settlement idempotency

| Field | Value |
|---|---|
| Account name | Test-CC-A8a-Idempotent |
| Type | credit_card |
| payment_due_day | 10 |
| statement_close_day | NULL |
| Purpose | PA6 external settlement RPC idempotency (call twice with same key) |

### A9 — Overpayment → advance pool

| Field | Value |
|---|---|
| Account name | Test-CC-A9-Overpayment |
| Type | credit_card |
| payment_due_day | 10 |
| statement_close_day | NULL |
| Purpose | PA4 overpayment routes to cc_advance_pool |

---

## Execution Order

1. Create staging project (Supabase dashboard).
2. Apply all 115 migrations (`npx supabase db push --remote` targeting staging ref).
3. Take P0 snapshot of staging DB.
4. Create test user via Supabase Auth dashboard (staging project only).
5. Create A1–A9 accounts in order above, via the app UI or server action (not direct DB insert).
6. Verify no A1–A9 account ID matches any production account ID (should be impossible given uuid generation, but verify).
7. Execute Phase 7H.5 test-account matrix (B1–B7, PA1–PA7, I3–I7, T5, AH1–AH8).
8. After validation: archive or delete all A1–A9 accounts and the test user.

---

## Safety Requirements During Execution

| Requirement | Reason |
|---|---|
| `.env.local` must point to staging, not production | Local dev server must not connect to production during test |
| `SUPABASE_SERVICE_ROLE_KEY` in `.env.local` must be the staging key | Prevents RLS bypass on production |
| Test user email must NOT be a real email | Prevents notification side effects |
| Cron job on staging should be disabled or point to a staging Vercel URL | Prevents cron-triggered billing on test accounts |

---

## Production Isolation Confirmation

**None of the A1–A9 accounts exist in production today.** This plan is preparation only. No creation commands have been issued.

---

*Phase 7H.6 Deliverable 5 | PREPARED NOT EXECUTED. No writes to any database.*
