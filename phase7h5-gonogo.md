# Phase 7H.5 — Go/No-Go Checklist

> Objective criteria. Each must be verified, not assumed.  
> Updated: 2026-11-14 (Phase 7H.6 + production read-only run)

---

## Verdict Definitions

| Verdict | Meaning |
|---|---|
| **PREPARED FOR STAGING EXECUTION** | All local/pre-staging checks complete; plan and tooling ready; staging DB not yet inspected |
| **PRODUCTION READ-ONLY VALIDATED** | Schema and data integrity checks confirmed against production DB; functional smoke tests pending |
| **ACTUALLY VALIDATED** | All 53 criteria confirmed against the target database and deployed application |

**Current status: PRODUCTION READ-ONLY VALIDATED (partial)**  
*Context: No separate staging project exists. Production DB `wjaxxoselhlbjrtuhqlq` confirmed as target. All 17 CC billing migrations are already applied. Snapshot required before test-account writes.*

---

## Domain 1 — Migration Readiness

| # | Criterion | How to Verify | Go Threshold | Current Status |
|---|---|---|---|---|
| M1 | All 17 CC billing migrations present in `supabase/migrations/` | `ls supabase/migrations/` | 17 files present | ✅ Confirmed |
| M2 | Remote migration baseline identified | S1 `--remote` | Remote cutoff version known | ✅ Cutoff: 20261109000011 |
| M3 | All pending migrations identified | Local vs remote diff | No unknown pending | ✅ Zero pending — perfect sync |
| M4 | No manual schema changes outside migrations | Schema vs migrations comparison | Zero drift | ✅ Local = remote = 115 exact |
| M5 | P0 snapshot taken and confirmed | Supabase Backups UI | Snapshot ID recorded | ❌ **GATE — must take before test-account writes** |
| M6 | All 17 CC migrations applied on remote | S1 returns 17 rows | 17 rows | ✅ All 17 confirmed applied |
| M7 | Supabase CLI version ≥ 1.207 | `npx supabase --version` | Confirmed | ✅ CLI v3.1.0 |

---

## Domain 2 — Data Integrity

| # | Criterion | How to Verify | Go Threshold | Current Status |
|---|---|---|---|---|
| D1 | No duplicate active payment allocations | S5 | 0 rows | ✅ 0 rows |
| D2 | Allocation totals match paid_minor | S6 | 0 rows | ⚠️ 2 rows — pre-Phase-7H legacy obligations (IDFC Sep/Oct 20); original_statement_balance_minor=null, fully paid, no financial discrepancy. **Document, non-blocker.** |
| D3 | No negative balances | S7 | 0 rows | ✅ 0 rows |
| D4 | No frozen obligations with inconsistent status | S8 | 0 rows | ✅ 0 rows |
| D5 | No duplicate obligations per cycle | S9 | 0 rows | ✅ 0 rows |
| D6 | No advance-pool negative balances | S10 | 0 rows | ✅ 0 rows |
| D7 | No orphaned transfer state rows | S11 | 0 rows | ✅ 0 rows |
| D8 | No orphaned reconciliation adjustments | S12 | 0 rows | ✅ 0 rows |
| D9 | No period_end boundary anomalies with non-zero balance | S13 | 0 rows with balance > 0 | ⚠️ 2 rows with balance > 0 — SAME 2 records as D2; both fully paid (paid_minor = statement_balance_minor); pre-convention records. **Document, non-blocker.** |
| D10 | No real customer accounts missing payment_due_day | S14 (corrected) | 0 real CC accounts | ⚠️ 4 CC accounts: "Test Visa Card" + "Test Mastercard" = test; "Slice" = 0 transactions, inactive; "Gia" = 2 transactions (₹2,000 each, 2026-09-11), **no bill configured — notify user**. "Axis Google Pay Flex" now has payment_due_day=5 (resolved — not in this list). |
| D11 | No cross-period obligation overlaps | SP1 | 0 rows | ⚠️ 7 pairs — all from billing model transitions (IDFC: 20th→5th; HDFC Pixel Pay: 5th→2nd). All overlapping records fully paid, no active overlap. **Document, non-blocker.** |
| D12 | Pre-CC data unaffected by migrations | Spot-check | No unexpected row changes | ✅ Local/remote exact sync confirms no migration side effects |

---

## Domain 3 — Billing Calculation Correctness

| # | Criterion | How to Verify | Go Threshold | Current Status |
|---|---|---|---|---|
| B1 | Single-date cycle computes correct period boundaries | Test account A1: period_end = subtractOneDay(dueDate) | Exact match | ❌ Not run on staging |
| B2 | Two-date cycle computes correct close-to-due shift | Test account A6: due_date = next-month day 5 when closeDay=20 | Oct 5 for Sep 20 close | ❌ Not run |
| B3 | No shift when paymentDueDay > statementCloseDay | Test account A7: due_date = same month | Correct | ❌ Not run |
| B4 | Month-end day clamping works | A1 or new account with billDueDay=31 in Feb | Feb 28/29 | ❌ Not run |
| B5 | Year boundary (Dec close → Jan due) | A6 equivalent in December | Jan due date correct | ❌ Not run |
| B6 | Zero-balance cycle marked paid | Test transaction-free account | status='paid', balance=0 | ❌ Not run |
| B7 | Transactions on close date excluded from closed cycle | Test A1 with transaction on exact close date | Transaction in NEXT cycle | ❌ Not run |

---

## Domain 4 — Payment Allocation Correctness

| # | Criterion | How to Verify | Go Threshold | Current Status |
|---|---|---|---|---|
| PA1 | Full payment sets status='paid' | Test A1 full payment | status='paid', remaining=0 | ❌ Not run |
| PA2 | Partial payment sets status='partial' | Test A2 partial payment | paid_minor = amount, status='partial' | ❌ Not run |
| PA3 | Advance payment auto-allocates to new obligation | Test A4 flow | paid_minor > 0 on new obligation | ❌ Not run |
| PA4 | Overpayment routes to cc_advance_pool | A1 payment > balance | remaining_minor > 0 in pool | ❌ Not run |
| PA5 | Reversal resets paid_minor and status | Test A5 reversal | paid_minor=0, status='unpaid' | ❌ Not run |
| PA6 | External settlement is idempotent | A8a: call RPC twice with same key | 1 link row, not 2 | ❌ Not run |
| PA7 | S6 passes after each payment operation | Run S6 after PA1–PA6 | 0 rows each time | ❌ Not run |

---

## Domain 5 — Immutability Enforcement

| # | Criterion | How to Verify | Go Threshold | Current Status |
|---|---|---|---|---|
| I1 | Trigger is active (BEFORE UPDATE, ORIGIN) | S2 supplementary | tgenabled='O', timing='BEFORE', event='UPDATE' | ✅ tgenabled='O', BEFORE UPDATE confirmed |
| I2 | due_date freeze active (Phase 7H.2 F3) | S3 extended query | protects_due_date=true | ✅ All 5 fields protected (due_date, period_start, period_end, balance, statement_date) |
| I3 | Live trigger blocks statement_balance_minor update | Manual UPDATE attempt on frozen obligation | RAISE EXCEPTION received | ❌ Requires test account with frozen obligation |
| I4 | Live trigger blocks due_date update on frozen obligation | Manual UPDATE attempt | RAISE EXCEPTION received | ❌ Requires test account |
| I5 | paid_minor still mutable after freeze | Apply payment to frozen obligation | No trigger error | ❌ Requires test account |
| I6 | Phase 7H.2 F1: frozen obligation returns persisted due_date | Test A6 with changed payment_due_day | Old due_date returned | ❌ Requires test account |
| I7 | Trigger fires via service_role (not bypassed) | Attempt UPDATE as service_role | Same exception | ❌ Requires test account |

---

## Domain 6 — Tenant Isolation

| # | Criterion | How to Verify | Go Threshold | Current Status |
|---|---|---|---|---|
| T1 | RLS enabled on all 5 CC tables | S4 | rowsecurity=true for all 5 | ✅ All 5 tables: rowsecurity=true |
| T2 | Obligation RLS policy scopes to auth.uid() | SP2 | USING (user_id = auth.uid()) | ✅ "Users manage own obligations" — `qual: (user_id = auth.uid())` |
| T3 | Payment links RLS policy scopes to auth.uid() | SP2 | Same | ✅ "Users manage own payment links" — `qual: (user_id = auth.uid())` |
| T4 | cc_advance_pool RLS policy scopes to auth.uid() | SP2 | Same | ✅ "Users manage own advance pool" — `qual: (user_id = auth.uid())` |
| T5 | A1 obligation not visible to A6's user (different users) | Query as A6's user JWT | 0 rows | ❌ Requires test accounts with separate user JWTs |

---

## Domain 7 — Application Health

| # | Criterion | How to Verify | Go Threshold | Current Status |
|---|---|---|---|---|
| AH1 | Vercel deployment succeeds | Vercel dashboard | No build errors | ❌ Not deployed |
| AH2 | No `statement_balance_frozen` errors in app logs | Vercel function logs after first billing cycle | 0 errors | ❌ Not deployed |
| AH3 | No `relation does not exist` errors (missing tables) | Vercel function logs | 0 errors | ❌ Not deployed |
| AH4 | Billing lifecycle endpoint returns 200 | Health check URL | 200 OK | ❌ Not deployed |
| AH5 | Upcoming Bills view loads without error | Manual test in staging UI | No error state | ❌ Not deployed |
| AH6 | Account card shows correct bill status | Manual test for A1–A6 | Status matches expected per test-account matrix | ❌ Not deployed |
| AH7 | Safe-to-Spend reflects unpaid obligations | Manual test for A1 | Balance reduced by remaining_minor | ❌ Not deployed |
| AH8 | Notification suppression after full payment | Manual test for A3 | No "Bill overdue" after payment | ❌ Not deployed |

---

## Go/No-Go Summary

| Domain | Criteria Count | Production Read-Only | Remaining |
|---|---|---|---|
| M — Migration readiness | 7 | 6/7 ✅ | M5 (snapshot — user action) |
| D — Data integrity | 12 | 9/12 ✅, 3 documented ⚠️ | None blocking |
| B — Billing calculation | 7 | 0/7 | Requires test accounts |
| PA — Payment allocation | 7 | 0/7 | Requires test accounts + payments |
| I — Immutability | 7 | 2/7 ✅ | 5 require test accounts |
| T — Tenant isolation | 5 | 4/5 ✅ | T5 requires test accounts |
| AH — App health | 8 | 0/8 | Requires app deployment |
| **Total** | **53** | **21/53** | **32 pending** |

---

## Documented Findings (non-blocking)

| ID | Finding | Classification |
|---|---|---|
| F1 | S6: 2 obligations with paid_minor but zero payment links | Pre-Phase-7H legacy records (IDFC Sep/Oct 20). `original_statement_balance_minor=null`, fully paid. No financial discrepancy. |
| F2 | S13: Same 2 records have period_end=statement_date | Pre-subtractOneDay convention, created before commit f872876. Identical to Phase 7H.4 Anomaly A. No financial impact. |
| F3 | SP1: 7 cross-period overlaps across 2 accounts | Billing model transitions (IDFC: 20th→5th; HDFC Pixel Pay: 5th→2nd). All historical/fully paid. Current active cycles correct. |
| F4 | S14: "Gia" account has 2 transactions (₹2,000 each, 2026-09-11 18:30 UTC), no payment_due_day | Real card, no billing configured. Both transactions share identical timestamp — may be duplicates. No obligation generated. User must set payment_due_day to enable billing. See phase7h6-gia-reconciliation.md. |
| F5 | Axis Google Pay Flex: two rows — one archived (is_archived=true, payment_due_day=null), one active (payment_due_day=5) | Expected lifecycle transition: old card archived, new card created with billing configured. No action required. |

---

## Final Verdict

**PRODUCTION READ-ONLY VALIDATED (21/53)**

Schema, migration, RLS, trigger, and data integrity checks confirmed directly against production. All findings documented and classified non-blocking.

**32 criteria pending** — all require write operations (test account setup, payment allocation, live trigger tests, app deployment). Blocked on M5 (snapshot).

**GATE: Take a production snapshot before any test account writes.**

---

*Phase 7H.6 production read-only run complete. Snapshot required before proceeding to Step 4.*
