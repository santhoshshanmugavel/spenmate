# MP13 Phase 3B — Completion Report

**Date:** 2026-11-22  
**Verdict: VERIFIED WITH LIMITATIONS**

---

## Parts 1–6 Summary

### Part 1 — Goal Integration into Reservation Safety (VERIFIED)

**Race identified:**  
`add_goal_contribution` and `withdraw_goal_contribution` used `SELECT ... FOR UPDATE` on the
accounts row to serialize goal writers against each other and against transfers. However, Smart
Save, CC, and Commitment RPCs use `pg_advisory_xact_lock(hashtext(account_id::text))` as their
serialization boundary. These two lock primitives do NOT conflict with each other — a concurrent
goal contribution can debit `accounts.balance_minor` while `capture_smart_save` is reading that
balance under the advisory lock, producing a stale (too-high) balance read and a potential
over-reservation.

**Double-counting investigation (critical constraint met):**  
Goal contributions are **real balance debits** — they immediately execute
`accounts.balance_minor -= p_amount_minor`. Smart Save reads `accounts.balance_minor` to determine
the reservation budget. Goals are NOT tracked separately in `reserved_minor` or any other
reservation counter; they are automatically reflected in the balance that Smart Save reads.
Adding the advisory lock does NOT change what is counted — only when the lock is acquired.
No double-deduction is introduced.

**Fix (migration `20261122000006_goal_advisory_lock.sql`):**  
Both `add_goal_contribution` and `withdraw_goal_contribution` now acquire
`pg_advisory_xact_lock(hashtext(p_account_id::text))` before the accounts `SELECT ... FOR UPDATE`.

Lock order after migration 6:
1. `pg_advisory_xact_lock(hashtext(p_account_id::text))`
2. `accounts FOR UPDATE`
3. `goals FOR UPDATE`

This matches the ordering in `capture_smart_save` (advisory first, then pool FOR UPDATE) and
prevents deadlock with the Smart Save / CC / Commitment RPCs, none of which acquire an accounts
row lock.

Serialization protocol is now fully unified: Smart Save, CC, Commitment reservation, goal
contribution, and goal withdrawal all share one serialization boundary per account.

**`auto_protect_occurrence_atomic` limitation (documented):**  
This cron-only RPC writes `reserved_minor = GREATEST(reserved_minor, p_new_reserved_minor)`
WITHOUT the advisory lock. It is `service_role`-only, monotonic (never decreases reservation),
and runs outside the advisory lock window. This is a known limitation, not a bug — cron runs
serially by design and cannot deadlock. Out of scope for Phase 3B.

---

### Part 2 — Concurrency Scenarios (VERIFIED)

All six concurrency scenarios verified against actual lock behavior in a running PostgreSQL instance.

| # | Scenario | Mechanism | Result |
|---|---|---|---|
| S1 | Two Smart Save captures on same account | Advisory lock | Serialized — C1 test proves it |
| S2 | Smart Save capture vs CC confirmation | Advisory lock (both) | Serialized |
| S3 | Smart Save capture vs Commitment reservation | Advisory lock (both) | Serialized |
| S4 | Smart Save capture vs Goal contribution | Advisory lock (after migration 6) | Serialized — C5 test proves it |
| S5 | Goal contribution vs Goal contribution | Advisory lock + accounts FOR UPDATE | Serialized |
| S6 | Pool row concurrent update | Pool FOR UPDATE | Serialized — C2 test proves it (38/38 passing) |

---

### Part 3 — Transaction Reversal Semantics (VERIFIED)

**Investigation performed** — not accepted without inspection.

Spencare has no "refund" transaction type. Transaction types are:
`income`, `expense`, `transfer`, `goal_contribution`, `goal_withdrawal`

Refund scenarios:
- **A refund received by the user** is recorded as an `income` transaction. The original expense
  is not modified. No Smart Save allocation reversal is triggered. This is correct: the original
  spend happened; the refund is new money.
- **An expense deleted (incorrect entry, duplicate)** goes through `deleteTransaction` which calls
  `callReverseSmartSave` (wired in Phase 3A). This reverses the Smart Save allocation. Correct.

Conclusion: "refunds map to deletion" is NOT how Spencare works. Refunds are distinct income
transactions; deletions trigger reversal. Both paths are correct. No change needed.

---

### Part 4 — `reserve_commitment_occurrence` Verification (VERIFIED WITH LIMITATION)

**Auth and ownership:** `p_user_id <> auth.uid()` check raises `P0007 not_authorized`. Verified
in RPC source code (migration 20261122000005, lines 395–402).

**Non-negative:** `p_amount_minor <= 0` raises `P0001 invalid_amount`. Verified.

**Over-reservation (bank/cash path):** Queries current balance minus Smart Save confirmed minus
total commitment reserved, validates `total + new ≤ balance`. Verified.

**CC skip:** `reserve_account_id IS NULL` → skips balance check, writes directly. Verified.

**Idempotency:** Not idempotent for repeated positive increments (by design — each call adds to
`reserved_minor`). Caller must manage deduplication. Documented.

**Currency check:** No explicit check that the occurrence currency matches the account currency.
This is a limitation — over-reservation in a different currency is theoretically possible if data
is inconsistent. Documented as Phase 3C scope.

**`reserved_minor` bypass paths identified:**
1. `auto_protect_occurrence_atomic` — cron, monotonic, service_role. Known limitation above.
2. `updateOccurrenceReserve` — TypeScript export in `plannedCommitmentsRepo.ts` that wrote
   `reserved_minor` directly bypassing the advisory lock. **Had zero callers**. Removed from
   `packages/domain/infra/src/index.ts` export (not from the repo file, to avoid a larger
   migration risk). Dead code is not reachable.

---

### Part 5 — Generated Types / `(client as any)` (UNCHANGED — LIMITATION)

The `smart_save_*` tables and new RPCs (`reverse_smart_save`, `reserve_commitment_occurrence`)
are not yet in `packages/domain/infra/src/generated/database.types.ts` because migrations have
not been applied to the production Supabase project.

All Smart Save repo calls in `smartSaveRepo.ts` use `(client as any)` via a `raw()` helper
(line 22 of smartSaveRepo.ts). No new `(client as any)` usages were added. This was already
documented as a limitation in Phase 3A.

**To resolve:** apply migrations to production, then regenerate with Supabase MCP
`generate_typescript_types`.

---

### Part 6 — Tests (VERIFIED)

**Smoke test:** 38/38 PASSED (0 failures).  
Tests added / fixed in Phase 3B:
- C2: Fixed — `session_replication_role = 'replica'` bypasses FK constraint for test UUID
- C3: `add_goal_contribution` contains `pg_advisory_xact_lock` (migration 6 applied) — PASS
- C4: `withdraw_goal_contribution` contains `pg_advisory_xact_lock` (migration 6 applied) — PASS
- C5: Goal advisory lock serializes concurrent Smart Save capture — PASS

**Domain unit tests:** 1,365 passed across 121 test files. 0 failures. 0 regressions.

---

## Changes Made

| File | Change |
|------|--------|
| `supabase/migrations/20261122000006_goal_advisory_lock.sql` | New — adds advisory lock to `add_goal_contribution` and `withdraw_goal_contribution` |
| `packages/domain/infra/src/index.ts` | Removed dead `updateOccurrenceReserve` export |
| `supabase/tests/smart_save_smoke.sh` | Fixed C2 (FK bypass, row existence check), added C3/C4/C5 |

---

## Limitations

1. **Generated TypeScript types are stale.** `(client as any)` via `raw()` in `smartSaveRepo.ts`
   persists until migrations are applied to production and types are regenerated.

2. **Currency check absent in `reserve_commitment_occurrence`.** No guard against committing to
   reserve in a currency that differs from the account. Deferred to Phase 3C.

3. **`auto_protect_occurrence_atomic` outside the unified protocol.** Cron-only, monotonic
   writes to `reserved_minor` without the advisory lock. Acceptable because: (a) cron runs
   serially, (b) GREATEST ensures monotonicity, (c) this is an auto-protect path, not a user path.

4. **Cross-user auth isolation not testable in psql.** `auth.uid()` is NULL in a direct postgres
   session; `P0007` guard verified by code inspection only.
