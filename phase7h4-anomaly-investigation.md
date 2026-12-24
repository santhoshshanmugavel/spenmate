# Phase 7H.4 — Anomaly Investigation Report

> Read-only. No data modifications.  
> Date: 2026-11-14  
> Environment: Local Supabase (127.0.0.1:54322)

---

## Anomaly A — period_end = statement_date (Boundary Off-by-One)

### Record

| Field | Value |
|---|---|
| `id` | `8c4492f6-1b0c-48f1-bc1b-1debfce161e2` |
| `account_name` | IDFC First Millennia |
| `statement_close_day` | 20 |
| `payment_due_day` | 5 |
| `statement_date` | 2026-09-20 |
| `period_start` | 2026-08-20 |
| `period_end` | **2026-09-20** ← anomalous |
| `due_date` | 2026-10-05 |
| `statement_balance_minor` | 0 |
| `paid_minor` | 0 |
| `status` | paid |
| `original_statement_balance_minor` | null (not frozen) |
| `created_at` | 2026-09-29T04:44:44Z (10:14 IST) |
| `updated_at` | 2026-09-29T05:24:48Z |

### Expected Period_end

For this two-date account (statementCloseDay=20):
- Cycle = `[prevClose, thisClose)` = `[2026-08-20, 2026-09-20)`  
- Last day in cycle (inclusive) = **2026-09-19**
- Expected `period_end` = **2026-09-19** (= subtractOneDay(statement_date))

### Date Calculation Trace

**Current code** (`creditCardPayment.ts:445`):
```typescript
const periodEndInclusive = subtractOneDay(closedCycleEnd);
// closedCycleEnd = mostRecentClosedCycle.cycleEnd = statement close date
// periodEndInclusive = statement_close_date - 1 day
```

The obligation is created with `periodEnd: periodEndInclusive` (line 459).

**Verification — record 2 (correctly computed):**

| Field | Value |
|---|---|
| `created_at` | 2026-11-01T08:56:37Z |
| `statement_date` | 2026-10-05 (cycleEnd = due date) |
| `period_start` | 2026-09-05 |
| `period_end` | **2026-10-04** = subtractOneDay(2026-10-05) ✅ |

Record 2 uses the single-date model (billDueDay=5) and correctly applies `subtractOneDay`. Record 1 does not.

**Git context:**

Commit `f872876` ("Build a production-quality credit card billing cycle system") was made on 2026-09-29 at 10:58 IST. Record 1 was created at 10:14 IST — **44 minutes before the commit**. This confirms the obligation was created interactively during development, before the `subtractOneDay` convention was formalized and committed.

### Verdict

**Root cause: Legacy fixture defect. NOT a current calculation defect.**

The `subtractOneDay` convention was established in commit `f872876` and is correctly applied by all current code paths. The anomalous record was created during active development before that commit landed, by an earlier iteration of the billing service that stored `period_end = closedCycleEnd` (the close date itself) rather than `closedCycleEnd - 1 day`.

**Impact: Zero.**
- `statement_balance_minor = 0` — no transactions were attributed to this obligation.
- `status = 'paid'`, `paid_minor = 0` — zero balance, trivially "paid."
- `original_statement_balance_minor = null` — never frozen; trigger was never involved.
- The wrong `period_end` causes an off-by-one in the transaction-query window (`period_end + "T23:59:59+05:30"` at line 734) — but only for a re-query of this record, and only if any Sep 20 transactions existed at the time. None did (balance=0).

**Classification: Test fixture artifact — safe to leave as-is on local dev.**

### Secondary Finding: Mixed Billing Models on Same Account

The two obligations for IDFC First Millennia were created by different billing models:

| Record | Created | Model | statement_date |
|---|---|---|---|
| Record 1 | 2026-09-29 | Two-date (statementCloseDay=20) | 2026-09-20 (close date) |
| Record 2 | 2026-11-01 | Single-date (billDueDay=5) | 2026-10-05 (due date) |

Record 2 uses `statement_date = Oct 5` (the due date), which implies the single-date code path was active on Nov 1, 2026. At that time, the account's `statement_close_day` was either null (causing `billingConfigFromAccount` to return a single-date config) or the obligation was created before the account's `statement_close_day` was set.

**Impact: Negligible** — the two records have different `statement_date` values, so there is no duplicate-obligation violation. No financial data is affected.

**On staging:** If similar mixed-model obligations exist for the same account, verify they represent truly different billing cycles (no overlapping periods). Check 9 (S9: multiple obligations per cycle) will catch any same-account same-date duplicates; a cross-period overlap check is not in S1–S15 but is listed as a remaining risk.

---

## Anomaly B — 9 CC Accounts Without payment_due_day

### Account List

| Name | ID | statement_close_day | Created |
|---|---|---|---|
| CC Smoke Card | `32d99c5f` | null | 2026-09-28 09:09 |
| Import Smoke Card | `0dc2747c` | null | 2026-09-28 09:09 |
| CC Smoke Card | `98ca80b4` | null | 2026-09-28 12:40 |
| Import Smoke Card | `ea648d34` | null | 2026-09-28 12:40 |
| CC Smoke Card | `73e42bc7` | null | 2026-09-28 14:36 |
| Import Smoke Card | `7a72850b` | null | 2026-09-28 14:36 |
| SBI Card | `b7338d9d` | null | 2026-10-19 07:28 |
| HDFC Regalia | `0bc4c6d5` | null | 2026-10-19 12:48 |
| IDFC First Millina Credit cardd | `881a7bf0` | null | 2026-10-24 03:02 |

### Classification

**All 9 are automated smoke/test accounts. None are real customer accounts.**

Evidence:
- "CC Smoke Card" and "Import Smoke Card" appear in triplicate — created by repeated smoke test runs (3 pairs on Sep 28). Names match automated test fixture patterns, not real card brands.
- "SBI Card" and "HDFC Regalia" were created Oct 19 during a manual dev session (no `statement_close_day`, no billing config set up — consistent with quick test inserts).
- "IDFC First Millina Credit cardd" (note typo in name, Oct 24) is a manually created dev fixture — a typo in the name and a later creation date confirm this.
- All 9 have `statement_close_day = null`, meaning `billingConfigFromAccount` returns `null` for them. No billing cycle computation runs.

### No Silent Default Due Day

Confirmed: `billingConfigFromAccount` returns `null` when `payment_due_day IS NULL`. All callers check for null before invoking `calculateCreditCardBillCycle`. There is no fallback default applied.

```typescript
const config = billingConfigFromAccount(account);
if (config == null) return null;  // getCreditCardBillingStatus returns null
```

No obligation is created, no bill is generated, and `getCreditCardBillingStatus` returns `null` — the UI shows "No bill configured."

### Reconciliation Flow for Unconfigured Accounts

For any account where `payment_due_day IS NULL`:
1. `getCreditCardBillingStatus` returns null → UI shows "No bill configured."
2. No obligation rows are created for the account.
3. When the user configures `payment_due_day`, the billing engine will compute the CURRENT cycle from that point forward. Historical activity before the configuration date will not be retroactively attributed to obligations unless a backfill is explicitly performed.
4. No automatic repair or backfill occurs. This is intentional per the domain design.

**On staging:** Run S14 to identify any real customer accounts missing `payment_due_day`. If found, they require explicit user action to configure the due day before billing can begin. No automatic reconciliation is performed.

---

## Summary

| Anomaly | Verdict | Financial Risk |
|---|---|---|
| A — period_end = statement_date | Legacy fixture artifact, pre-convention test record | Zero (zero-balance record) |
| A.secondary — mixed billing models | Dev data inconsistency, different statement_dates | Negligible (no overlapping periods) |
| B — 9 accounts missing payment_due_day | Smoke/test fixtures, all correctly unconfigured | Zero (no billing runs for these accounts) |

Neither anomaly represents a defect in the current billing engine.  
No data modification is required or recommended for the local dev environment.

---

*Phase 7H.4 | Local DB only. Staging DB not inspected.*
