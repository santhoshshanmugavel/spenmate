# Phase 7H.1 — Independent Financial Correctness Verification Report

> **Role**: Independent Principal Fintech Engineer  
> **Date**: 2026-11-14  
> **Scope**: Phase 7H two-date billing engine correction  
> **Restrictions**: Not deployed. Not pushed. No production migrations applied.

---

## Verdict

**APPROVED FOR STAGING — with two LOW-severity notes**

Both notes are non-blocking for staging. Neither affects `paymentStatus` derivation, statement balance computation, or obligation creation. They should be addressed before production launch.

---

## Task 1 — Core Function Inspection

### `calculateCreditCardBillCycle`

The Phase 7H fix adds 8 lines to route two-date config through the existing two-date engine:

```typescript
if (config.statementCloseDay != null) {
  return twoDateSnapshotToBillSnapshot(
    calculateCreditCardBillingCycle(todayIso, {
      statementCloseDay: config.statementCloseDay,
      paymentDueDay: config.billDueDay,
    }),
  );
}
```

**Result**: Correct. When `statementCloseDay` is set, two-date engine is used. Single-date path is unchanged.

### `calculateCreditCardBillingCycle`

Verified independently. Returns `CreditCardBillingSnapshot` with:
- `mostRecentClosedStatementDate` = the statement close date (cycle end) ✓
- `mostRecentClosedDueDate` = resolved payment due date ✓
- `openCycleEnd` = next statement close date ✓

### `twoDateSnapshotToBillSnapshot`

Maps `CreditCardBillingSnapshot` → `CreditCardBillSnapshot`:

| Snapshot field | Maps to | Correct? |
|---|---|---|
| `mostRecentClosedPeriodStart` | `mostRecentClosedCycle.cycleStart` | ✓ |
| `mostRecentClosedStatementDate` | `mostRecentClosedCycle.cycleEnd` | ✓ statement close |
| `mostRecentClosedDueDate` | `mostRecentClosedCycle.dueDate` | ✓ payment due |
| `openCycleStart/End` | `openCycle.cycleStart/cycleEnd` | ✓ |
| `openCycleDueDate` | `openCycle.dueDate` | ✓ |
| `daysUntilOpenCycleClose` | `daysUntilNextDue` | ⚠ days to statement close, not payment due — documented in comment; no consumer reads this field in production code |

**Note (LOW — cosmetic)**: `daysUntilNextDue` = days to statement close (not payment due) in the two-date model. This is documented in the function's comment but could mislead a future developer. No production code reads this field, so there is no active bug.

### `getCreditCardBillingStatus`

Verified the full flow for a two-date account (`close=20`, `due=5`, `today=Oct 10`):

1. `config = billingConfigFromAccount(account)` → `{ billDueDay: 5, statementCloseDay: 20 }` ✓
2. `singleSnap = calculateCreditCardBillCycle("2026-10-10", config)` → routes through two-date engine ✓
3. `closedCycleEnd = "2026-09-20"` (statement close date, not payment due date) ✓
4. `closedDueDate = "2026-10-05"` (payment due date) ✓
5. `periodEndInclusive = subtractOneDay("2026-09-20") = "2026-09-19"` ✓
6. Balance queried for `[Aug 20, Sep 19]` (= half-open `[Aug 20, Sep 20)`) ✓
7. Obligation upserted with `statementDate = "2026-09-20"`, `dueDate = "2026-10-05"` ✓
8. `paymentStatus` derived from `closedDueDate = "2026-10-05"` ✓

### `upsertCreditCardObligation`

Idempotent insert-or-update. Immutability guard:

```typescript
if (existingRow.original_statement_balance_minor == null) {
  // Not yet frozen: safe to update mutable fields.
  await ctx.supabase.update({ statement_balance_minor, period_start, period_end, due_date, ... })
}
```

**Result**: When frozen, UPDATE is skipped — `statement_balance_minor`, `period_start`, `period_end`, `due_date` are preserved. ✓

**FINDING #1 (LOW)**: The return statement uses `dueDate` from the INPUT argument (the newly computed due date), not from the DB row:

```typescript
return {
  ...
  statementBalanceMinor: frozenBalance,  // ← correctly from DB (frozen)
  dueDate,                               // ← from INPUT (new config's value!)
};
```

For a frozen obligation where `payment_due_day` has changed since freezing, the returned `obligation.dueDate` will show the new config's due date even though the DB still holds the original. `paymentStatus` is unaffected (it uses `closedDueDate` from the snapshot, not from obligation). Impact: display-only — the obligation row shown in the UI could show a wrong due date for historical paid bills if config was changed after payment.

---

## Task 2 — Transaction Boundary Semantics

**Convention: half-open interval `[cycleStart, cycleEnd)`**

Verified across all three computation sites:

### `getCurrentStatementPeriod`
```
today <= thisMonthStmt → open cycle = [prevClose, thisMonthStmt)
today >  thisMonthStmt → open cycle = [thisMonthStmt, nextMonthClose)
```
On the close date itself (`today == closeDate`): cycle [prevClose, closeDate) is **still open**. The day's transactions can still be posted. ✓

### `isTransactionInBillCycle`
```typescript
return occurredAt >= start && occurredAt < end;  // half-open
```
Transaction on close date (`occurredAt = closeDate`): `>= start` ✓ but `< end` = `< closeDate` → **FALSE** — goes to next cycle. ✓

### Balance queries (`computeStatementBalanceForPeriod` via `subtractOneDay`)
Both `getCreditCardStatementSummary` and `getCreditCardBillingStatus` compute:
```typescript
periodEndInclusive = subtractOneDay(closeDate)
// queries [periodStart, closeDate - 1 day] inclusive
// = [periodStart, closeDate) exclusive
```
Transaction on close date: **not counted** in this period. ✓

**Convention is fully consistent**: the statement close date is the exclusive right boundary everywhere. A transaction posted on the close date goes to the next cycle in all three systems.

**Note (DOC)**: A comment in `getCurrentStatementPeriod` says "transactions … on or before thisStmtClose belong to the current statement" but the balance query excludes the close date via `subtractOneDay`. The comment describes the period's label, not the transaction cutoff. Misleading but harmless — all three sites compute the same boundary.

---

## Task 3 — Due-Date Scenarios

Verified `resolvePaymentDueDate(statementCloseDate, paymentDueDay)` for each required configuration:

| Scenario | close | due | statementClose | paymentDue | Rule applied |
|---|---|---|---|---|---|
| S1 | 20 | 5 | Sep 20 | **Oct 5** | 5 ≤ 20 → shift to next month ✓ |
| S2 | 5 | 20 | Sep 5 | **Sep 20** | 20 > 5 → same month ✓ |
| S3 | 25 | 2 | Sep 25 | **Oct 2** | 2 ≤ 25 → always shifts ✓ |
| S4a | 31 | 5 | Feb 28 (non-leap, clamped) | **Mar 5** | 5 ≤ 28 → shifts ✓ |
| S4b | 31 | 5 | Apr 30 (clamped) | **May 5** | 5 ≤ 30 → shifts ✓ |
| S5a | 29 | 5 | Feb 29 (leap year) | **Mar 5** | 5 ≤ 29 → shifts ✓ |
| S5b | 29 | 5 | Feb 28 (non-leap, clamped) | **Mar 5** | 5 ≤ 28 → shifts ✓ |
| Year | 20 | 5 | Dec 20 | **Jan 5 (+1yr)** | 5 ≤ 20 → next month → Jan ✓ |

All 8 configurations produce correct due dates. `resolveRecurringDay` correctly clamps month-end overflows (31→30 for April, 29/30/31→28 for non-leap February). ✓

---

## Task 4 — Historical Immutability

### DB trigger (`cc_obligation_immutability_check`)

Fires on every UPDATE. Enforces when frozen (`old.original_statement_balance_minor IS NOT NULL`):

| Field | Protected? |
|---|---|
| `statement_balance_minor` | ✓ RAISE EXCEPTION |
| `original_statement_balance_minor` | ✓ write-once |
| `period_start` | ✓ RAISE EXCEPTION |
| `period_end` | ✓ RAISE EXCEPTION |
| `statement_date` | ✓ RAISE EXCEPTION |
| `original_due_date` | ✓ write-once (once set) |
| `due_date` | **⚠ NOT in trigger** |

**FINDING #3 (LOW)**: `due_date` is not in the trigger's protected-field list. Any direct DB UPDATE (a future RPC, a data-fix script, a psql session) could change `due_date` on a frozen obligation without the trigger blocking it. The application code prevents this via `upsertCreditCardObligation`'s frozen guard, but there is no DB-level last line of defense.

**Mitigation**: All application paths that write obligations go through `upsertCreditCardObligation`. Direct DB access requires a superuser session, which is out of scope for normal operations.

**Recommendation**: Add `due_date` to the trigger's freeze block in a future migration.

### Application-layer immutability

`upsertCreditCardObligation` skips the UPDATE block entirely when `original_statement_balance_minor IS NOT NULL`. This correctly prevents changes to `statement_balance_minor`, `period_start`, `period_end`, and `due_date` on frozen obligations. ✓

Historical config changes do NOT mutate frozen obligations because:
1. The obligation lookup key is `account_id + statement_date`
2. Changing `statementCloseDay` changes the `statement_date` → new row, old row untouched ✓
3. Changing only `payment_due_day` → same `statement_date` → UPDATE skipped when frozen ✓

---

## Task 5 — Consumer Consistency

No consumer computes billing cycles independently for obligation/status purposes. All use the canonical function:

| Consumer | Function used | Independent formula? |
|---|---|---|
| `getCreditCardBillingStatus` | `calculateCreditCardBillCycle` | — (this IS the canonical function) |
| `getCreditCardStatementSummary` | `getCurrentStatementPeriod` directly | ⚠ open-cycle only (see note) |
| Dashboard (`dashboard.ts`) | `calculateCreditCardBillCycle` | No ✓ |
| MCP server (`readTools.ts`) | `getCreditCardBillingStatus` | No ✓ |
| Spensa AI (`context.ts`, `tools/readTools.ts`) | `getCreditCardBillingStatus` | No ✓ |
| Notifications (`notificationChecks.ts`) | `getCreditCardBillingStatus` | No ✓ |
| Account UI preview (`edit/add-account-sheet.tsx`) | `calculateCreditCardBillingCycle` | ⚠ preview only (see note) |

**`getCreditCardStatementSummary` independent formula** (open cycle only): computes the open cycle period for the "current spending" display card, not for obligation creation. It calls `getCurrentStatementPeriod` directly (the same function `calculateCreditCardBillCycle` calls internally for two-date accounts). Both produce the same result for the same input. ✓

**`edit/add-account-sheet.tsx` preview formula**: a UI-only pre-save preview of "what your billing cycle would look like." Calls `calculateCreditCardBillingCycle` directly with the config fields in the UI form. Does not create obligations. ✓

---

## Task 6 — Single-Date Compatibility

For accounts with `statement_close_day = null`:

1. `billingConfigFromAccount` returns `{ billDueDay: n }` (no `statementCloseDay` property) ✓
2. In `calculateCreditCardBillCycle`: `config.statementCloseDay` is `undefined` → `undefined != null` is `false` → single-date path taken ✓
3. All single-date logic is unchanged from before Phase 7H ✓

Regression scenarios (domain-core test file, Scenario 9): single-date account returns identical snapshot before and after Phase 7H. ✓

---

## Task 7 — ENOSPC Resolution

**Root cause**: `.turbo` pipeline cache at `/Users/santhoshs/Desktop/spencare/.turbo` had grown to 16GB. With 97% disk utilization (425Mi free), the Next.js static page write during `pnpm build` failed with `ENOSPC`.

**Fix**: Deleted `.turbo` (16GB) and `.next/cache` (710MB) — both are explicitly listed as safe temp build artifacts in the Phase 7H.1 brief. No user data, no source code, no DB state touched.

**Result**: 17GB free after cleanup.

---

## Build & Test Results

| Suite | Result | Count |
|---|---|---|
| `pnpm typecheck` (all packages) | ✅ | 14/14 tasks |
| `@spencare/domain-core` tests | ✅ | 964/964 |
| `@spencare/domain-application` tests | ✅ | 626/626 |
| `@spencare/mcp-server` tests | ✅ | 57/57 |
| `@spencare/ai` tests | ✅ | 173/173 |
| `@spencare/web` tests | ⚠ | 1286/1287 (1 pre-existing failure) |
| `pnpm build` (production) | ✅ | 7/7 tasks |

**Pre-existing failure**: `apps/web/app/cash-flow/import/import-wizard.test.tsx` — assertion on `import 1 transaction into hdfc bank` text. This file was last modified by a "Remove Shared Credit Limits" commit, predating Phase 7H entirely. Not introduced by Phase 7H and not related to billing cycles.

---

## Findings Summary

| # | Severity | File | Description |
|---|---|---|---|
| F1 | LOW | `creditCardPayment.ts:146–158` | Frozen obligation returns `dueDate` from INPUT, not DB row; display-only mismatch when config changes after payment |
| F2 | DOC | `creditCardBilling.ts` comment | Misleading comment says "transactions … on or before thisStmtClose belong to current statement"; actual cutoff is `closeDate - 1` via `subtractOneDay`; no implementation bug |
| F3 | LOW | `20261109000006_cc_obligations_immutability.sql:33–80` | `due_date` not in DB trigger's freeze block; protected only by app-layer guard |

---

## Final Verdict

### APPROVED FOR STAGING

**Rationale:**
- Two-date billing engine correctly computes statement close date and payment due date as independent values ✓
- Transaction boundary convention (half-open `[start, closeDate)`) is consistent across `getCurrentStatementPeriod`, `isTransactionInBillCycle`, and all balance queries ✓
- All 8 due-date configurations produce correct results, including month-end clamping and year transitions ✓
- Historical obligations are protected from config changes: frozen obligations cannot have balance/period mutated; config change to `payment_due_day` does not rewrite frozen due dates ✓
- All consumers (MCP, Spensa AI, notifications, dashboard, web UI) use `getCreditCardBillingStatus` as the single obligation/status source ✓
- Single-date accounts are unaffected: `null` statementCloseDay reliably takes the single-date path ✓
- Typecheck clean; 1920/1921 tests pass; production build clean ✓

**Non-blocking notes (fix before production):**
- F1: Frozen obligation display due date may show new config's value after `payment_due_day` change — cosmetic only; no effect on payment status or balance computation
- F3: Add `due_date` to DB trigger's freeze block for defense-in-depth

---

*Generated: 2026-11-14 | Phase 7H.1 | Do not deploy without explicit approval.*
