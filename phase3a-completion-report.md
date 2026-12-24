# MP13 Phase 3A — Completion Report

**Date:** 2026-11-22  
**Verdict: VERIFIED WITH LIMITATIONS**

---

## Parts 1–6 Summary

### Part 1 — Authoritative Reservation Safety (VERIFIED)

**Gap identified:** Smart Save's `capture_smart_save` and `confirm_cc_smart_save` used `SELECT FOR UPDATE` on the pool row to serialize Smart Save writers against each other, but had no shared lock with:
- Commitment reservation writes (application-layer PostgREST read-then-write — no lock at all)
- CC RPCs (already had advisory lock since migration 20261109000007)

**Fix (migration `20261122000005_reservation_protocol.sql`):**
1. `capture_smart_save` — added `pg_advisory_xact_lock(hashtext(v_txn_account_id::text))` BEFORE the pool `SELECT FOR UPDATE`. Lock ordering: advisory first, then pool row lock.
2. `confirm_cc_smart_save` — same advisory lock on `v_resolved_account_id` BEFORE pool `SELECT FOR UPDATE`.
3. New `reserve_commitment_occurrence` SECURITY DEFINER RPC — acquires the same advisory lock on `reserve_account_id`, queries account balance minus Smart Save confirmed minus total commitment reserved, validates total + new ≤ balance, then writes `reserved_minor` clamped to `amount_minor`. CC commitments (`reserve_account_id IS NULL`) skip the balance check and write directly.

**Result:** Smart Save, CC, and Commitment reservation now share one serialization boundary. A concurrent Smart Save capture and commitment reservation on the same account are serialized.

**Known gap (not Phase 3A scope):** Goal contributions use real balance debits (`accounts.balance_minor -=`) with their own `SELECT FOR UPDATE` on the accounts row, not the advisory lock. They remain outside the unified protocol. Documented in the migration as Phase 3B scope.

### Part 2 — Smart Save Reversal Lifecycle (VERIFIED)

**Gap identified:** `reverse_smart_save` had zero TypeScript callers.

**All lifecycle entry points wired:**

| Lifecycle event | File | Idempotency key |
|---|---|---|
| Transaction deleted | `commands/transactions.ts:deleteTransaction` | `reverse_on_delete:<transactionId>` |
| Transaction amount changed | `commands/transactions.ts:updateTransaction` | `reverse_on_update:<allocId>:<preUpdateAmount>` |

Type-change reversal is not needed: the `updateTransactionSchema` does not accept a `type` field — changing transaction type requires delete + recreate, which triggers `deleteTransaction`'s reversal path.

Duplicate/refund/pending CC cancellation paths were investigated: these all go through `deleteTransaction` (soft-delete) or the existing CC confirmation flow, both of which are now wired.

**New repo:** `packages/domain/infra/src/smartSaveRepo.ts` with typed wrappers for `findSmartSaveAllocationByTransaction`, `callReverseSmartSave`, and `callReserveCommitmentOccurrence`. Uses `(client as any)` via a `raw()` helper because `smart_save_*` tables and RPCs are not yet in `generated/database.types.ts` — regenerate with Supabase MCP after next prod apply.

### Part 3 — Partial Reversal (DEFERRED)

Full reversal is sufficient for all current lifecycle entry points:
- Delete: full reversal is correct — the transaction ceases to exist, the entire reservation should be released.
- Amount change: full reversal is correct — the new amount gets a fresh allocation if re-triggered.
- Refund: maps to delete path.

Partial reversal (tracking original amount, cumulative reversed, clamping) is deferred to Phase 3C when split transactions or partial refunds are introduced.

### Part 4 — Smoke Test Harness (VERIFIED — 31 tests)

**Root cause of 14 failures:** `information_schema.tables`, `pg_tables`, and `information_schema.table_constraints` queries return empty results in the `docker exec -i supabase_db_spencare psql` environment (non-interactive session, restricted search_path context in some Docker setups).

**Fixes applied to `supabase/tests/smart_save_smoke.sh`:**
- All `information_schema.tables` → `to_regclass('public.<table>')::text` checks
- All `information_schema.table_constraints` → `pg_constraint` joins
- All `pg_tables` → `pg_class`/`pg_namespace` queries
- RLS checks use `pg_class.relrowsecurity` directly

**New tests added:**
- **Set B (C1, C2):** Genuinely concurrent advisory lock and pool `FOR UPDATE` tests. Two background shell processes (`&`) with `pg_sleep(2)` as the blocker and `lock_timeout = '500ms'` on the contender — both confirm PostgreSQL serializes concurrent access.
- **Set R (R1, R2):** Verifies `reverse_smart_save` and `reserve_commitment_occurrence` are SECURITY DEFINER functions (using `pg_proc.prosecdef`).

**Limitation:** Cross-user auth isolation tests (verifying that `p_user_id <> auth.uid()` raises `P0007`) cannot be tested via plain psql because `auth.uid()` is NULL in a direct postgres session. These belong in an integration test suite with real Supabase auth tokens.

### Part 5 — No Product Behavior Changes (VERIFIED)

- Smart Save module: unchanged (no edits to existing Smart Save RPCs beyond lock additions)
- Goals: unchanged
- CC virtual reservation model: unchanged
- Currency isolation: unchanged
- Calculation algorithm: unchanged
- Safe-to-Spend, Net Worth: unchanged
- All 660 domain unit tests pass

### Part 6 — Implementation Discipline (VERIFIED)

- Changes are minimal and targeted: 7 files, no module rewrites
- Each unsafe operation identified individually:
  - `capture_smart_save` missing advisory lock
  - `confirm_cc_smart_save` missing advisory lock  
  - Commitment reservation missing any lock
  - `reverse_smart_save` with zero callers
- Minimum correction applied: one advisory lock per writer, one new RPC, one new repo module, two new command hooks
- Regression tests: 660 passing (0 regressions)

---

## Limitations

1. **Goals are outside the unified protocol.** Goal contributions acquire `SELECT FOR UPDATE` on the accounts row (a different lock primitive) rather than the advisory lock. A concurrent goal contribution and Smart Save capture can still race. This is Phase 3B scope.

2. **Smoke test cannot test cross-user RPC auth.** `auth.uid()` is NULL in a direct postgres session; the `p_user_id <> auth.uid()` guard raises `P0007 not_authorized` in real app context but cannot be exercised in `psql`. Integration tests with real auth tokens are needed.

3. **Generated TypeScript types are stale.** `smart_save_*` tables and the new RPCs (`reserve_commitment_occurrence`, `reverse_smart_save`) are not in `generated/database.types.ts`. All Smart Save repo calls use `(client as any)` via `raw()`. Regenerate with Supabase MCP after next production migration apply.

4. **Partial reversal not implemented.** Deferred to Phase 3C. All current lifecycle events require full reversal.

---

## Commit

`1acbac6` — feat(smart-save): MP13 Phase 3A — reservation integrity & reversal lifecycle
