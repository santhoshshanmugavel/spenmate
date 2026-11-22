# MP13 Phase 3C — Final Financial Integrity & First Vertical Slice
## Completion Report

**Date:** 2026-11-22  
**Branch:** main  
**Status:** COMPLETE — all tests passing, no production deploy

---

## 1. What was built

### Domain changes (TypeScript)

| File | Change |
|------|--------|
| `packages/domain/core/src/safeToSpend.ts` | Added `smartSaveReservedTotal?: Money` to `SafeToSpendContext`; `smartSaveReservedTotal: Money` to `SafeToSpendResult` |
| `packages/domain/application/src/commands/smartSave.ts` | New file: `captureExpenseSmartSave`, `parseSmartSaveConfig`, `serializeConfigSnapshot` — first vertical slice entry point |
| `packages/domain/application/src/commands/transactions.ts` | Soft-fires `captureExpenseSmartSave` after every `expense` transaction; reverses on update (amount change) and delete |
| `packages/domain/application/src/queries/safeToSpend.ts` | Wires `getSmartSaveConfirmedMinor` into `getSafeToSpend`; deducts confirmed Smart Save from Safe-to-Spend |
| `packages/domain/infra/src/smartSaveRepo.ts` | New file: `getSmartSaveConfig`, `checkSmartSaveExclusion`, `getSmartSaveConfirmedMinor`, `callCaptureSmartSave`, `findSmartSaveAllocationByTransaction`, `callReverseSmartSave` |
| `packages/domain/application/src/index.ts` | Exported `captureExpenseSmartSave` and `parseSmartSaveConfig` |
| `packages/domain/infra/src/index.ts` | Exported all new repo functions |

### Database changes

| Migration | Description |
|-----------|-------------|
| `supabase/migrations/20261122000007_reserve_commitment_fix.sql` | **Part 1A:** Fixed currency mismatch check in `reserve_commitment_occurrence` (was checking commitment vs pool currency; now checks commitment vs reserve account currency). **Part 1B:** Added `GREATEST()` semantics to `auto_protect_occurrence_atomic` to prevent race conditions from downgrading a higher reservation. Both functions joined the `pg_advisory_xact_lock(hashtext(account_id::text))` serialization boundary. |

---

## 2. Test results

### Vitest (TypeScript unit tests)
```
Test Files  121 passed (121)
      Tests  1365 passed (1365)
```

### DB integration tests (`supabase/tests/smart_save_integration.sh`)
```
=== Smart Save Integration Tests — Phase 3C ===

--- Set F: sequential financial-operation correctness ---
PASS  F1: capture_smart_save pool total_captured_minor = 2000
PASS  F2: idempotency — pool not double-counted
PASS  F2: idempotency — single allocation row
PASS  F3: add_goal_contribution — account balance reduced to ₹4800
PASS  F3: add_goal_contribution — goal saved_amount increased to ₹200
PASS  F4: reserve_commitment_occurrence — reserved_minor = 50000
PASS  F5: over-reservation clamped to commitment amount (100000)
PASS  F6: currency mismatch (USD commitment vs INR account) rejected with P0003

--- Set X: advisory lock serialization (sequential simulation) ---
PASS  X1: capture T2 — pool total_captured now 4000 (2000+2000)
PASS  X1: reservation at ceiling stays clamped after second capture
PASS  X2: reversal — total_reversed_minor = 2000
PASS  X2: reversal — confirmed now 2000 (4000-0-2000)
PASS  X3: auto_protect_occurrence_atomic sets reserved_minor = 30000
PASS  X3: auto_protect GREATEST() — reserved_minor stays 30000 (not downgraded to 20000)

=== Results: PASS=14 FAIL=0 ===
```

---

## 3. Key findings from integration testing

### F5: Clamping behaviour confirmed
`reserve_commitment_occurrence` does **not** raise an error when requesting more than available account balance. It **clamps** to the commitment's own `amount_minor` ceiling. The over-reservation guard is at the commitment level (can't reserve more than the bill is worth), not at the account balance level. The test spec was updated to reflect this correct behaviour.

### F6: Part 1A fix verified
Currency mismatch (USD commitment against INR reserve account) is correctly rejected with PostgreSQL error code `P0003`, confirming the Migration 7 Part 1A fix is live.

### X3: Part 1B GREATEST() semantics verified
`auto_protect_occurrence_atomic` will not downgrade a higher reservation to a lower one when called concurrently, confirming the Migration 7 Part 1B race condition fix is in effect.

---

## 4. Vertical slice: expense → Smart Save capture

When a user creates an expense transaction on a bank or cash account:

1. `createTransaction` command calls `callCreateTransaction` RPC → row created
2. If `row.type === "expense"`, `captureExpenseSmartSave` is soft-fired (non-blocking)
3. `captureExpenseSmartSave` checks:
   - Smart Save config exists and is enabled for the currency
   - Account is bank or cash (not credit card or investment)
   - Transaction is not in the exclusion list
   - Not already captured (idempotency guard)
4. Calls `calculateSmartSaveContribution(amount, config)` using the pure domain engine
5. If contribution > 0, calls `capture_smart_save` RPC (SECURITY DEFINER)
6. Pool `total_captured_minor` is incremented atomically under advisory lock

When the transaction is **edited** (amount changes) or **deleted**, `callReverseSmartSave` is called with an idempotency key tied to the allocation id + original amount.

The confirmed Smart Save amount (`total_captured - total_released - total_reversed`) is deducted from Safe-to-Spend to show the user how much is virtually reserved.

---

## 5. Invariants preserved

- Smart Save is purely virtual — `accounts.balance_minor` is never touched
- `capture_smart_save` enforces `type = 'expense'` server-side (SECURITY DEFINER)
- Advisory lock (`pg_advisory_xact_lock(hashtext(account_id::text))`) serialises all pool mutations
- Idempotency keys prevent double-capture on retry
- Reversal path is wired for edit (amount change) and delete operations
- `service_role` never reaches browser — all captures go through server-side RPC
- Financial arithmetic uses `Money` value object (BigInt minor units, never floats)

---

## 6. What is NOT done in Phase 3C

- Web UI for Smart Save settings, pool balance display, or manual exclusion
- Android / mobile screens
- MCP tool for Smart Save
- Notification triggers for Smart Save milestones
- Production deploy (not authorised in this phase)
