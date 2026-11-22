# MP13 — Phase 1 Verification & Phase 2 Completion Report

## Part A: Phase 1 Verification

### A1. `multiplyRational` — pure bigint, no IEEE-754

**VERIFIED.** `Money.multiplyRational` (Money.ts:257–305) uses only `bigint` arithmetic throughout. There is no `Number()` conversion, no `/100` division, and no `Math.round()`. The fast-path (`product % d === 0n`) uses `bigint` modulo. The rounding path uses `bigint` comparisons.

### A2. Banker's rounding (round-half-to-even) — including negatives

**VERIFIED.** The logic:
```
twiceRemainder < d  → round down (truncate)
twiceRemainder > d  → round up
twiceRemainder === d → round to even (quotient % 2n === 0n ? quotient : quotient + 1n)
```
Negatives: `absProduct` strips sign; `signed = product < 0n ? -rounded : rounded` reapplies it. The rounding is on the absolute magnitude, then sign is reapplied — consistent with round-half-to-even for negative numbers (e.g., −1100.50 * 1% = −11.00, rounds down in absolute terms).

Manual verification of test case `110050n * 1/100`:
- `product = 110050n * 1n = 110050n`, not negative
- `product % 100n = 50n ≠ 0n` (slow path)
- `absProduct = 110050n`, `quotient = 1100n`, `remainder = 50n`
- `twiceRemainder = 100n === den (100n)` → banker's: `1100n % 2n = 0n` → round down → `1100n`
- Expected test result: `roundUp(950) + 1100 + 5000 = 7050n` ✓

### A3. No floating-point in Smart Save financial calculations

**VERIFIED.** `smartSave.ts` uses only:
- `bigint` arithmetic (`%`, `-`, `+`, `===`, `0n`, `1n`)
- `amount.multiplyRational(num, den)` — pure bigint (A1 above)
- `Money.fromMinorUnits(contributionMinor, ...)` — integer constructor

No `Number()`, no `Math.round()`, no `/100`, no `parseFloat`. ADR-0002 compliant.

### A4. Tier boundaries match approved INR calculation rules

**VERIFIED.** `INR_SMART_SAVE_CONFIG` tier boundaries in minor units (paise):

| Tier | Range | Rule |
|------|-------|------|
| Excluded | < 600 (< ₹6) | `exclusionThresholdMinor: 600n` |
| Tier 1 | 600–9999 (₹6–₹99.99) | `roundUpToMinor: 1000n, fixedContributionMinor: 1000n` |
| Tier 2 | 10000–99999 (₹100–₹999.99) | `roundUpToMinor: 1000n, fixedContributionMinor: 2000n` |
| Tier 3 | 100000–999999 (₹1,000–₹9,999.99) | `roundUpToMinor: 1000n, fixedContributionMinor: 5000n, 1%` |
| Tier 4 | 1000000+ (₹10,000+) | `roundUpToMinor: 1000n, fixedContributionMinor: 10000n, 1%` |

Boundaries are inclusive: `amountMinor >= t.minAmountMinor && (t.maxAmountMinor === null || amountMinor <= t.maxAmountMinor)`. The boundary 9999/10000 (₹99.99/₹100.00) is verified by test cases at lines 76–77 and 59–60.

### A5. Exact-multiple behavior — round-up = zero

**VERIFIED.** Line 150–151:
```typescript
const rem = amountMinor % tier.roundUpToMinor;
const roundUpMinor = rem === 0n ? 0n : tier.roundUpToMinor - rem;
```
When `amountMinor` is an exact multiple of `roundUpToMinor`, `rem === 0n` and `roundUpMinor = 0n`. Test: `₹10.00 (1000)` → `roundUp=0, fixed=1000 → 1000 paise` ✓.

### A6. Fixed contributions and round-up calculated independently

**VERIFIED.** Line 160:
```typescript
const contributionMinor = roundUpMinor + tier.fixedContributionMinor + percentageMinor;
```
The three components are summed. No component affects another's calculation. `roundUpMinor` uses `amountMinor % tier.roundUpToMinor`; `percentageMinor` uses `amount.multiplyRational(num, den)` on the original `amount`; `fixedContributionMinor` is a constant from the tier config.

### A7. Currency precision is metadata-driven

**VERIFIED.** The `SmartSaveConfig` carries the `currency` field and all tier amounts in minor units. The engine returns `Money.fromMinorUnits(contributionMinor, amount.currencyCode)`, using the caller's currency directly. The test `USD_CONFIG` (smartSave.test.ts:170–191) confirms independent operation with a different currency.

### A8. Pool calculations cannot produce negative confirmed reservations

**VERIFIED** at both layers:
- **Domain layer** (`calculateConfirmedReservation`): `captured - released - reversed`. The domain function makes no assertion; it is a pure arithmetic formula.
- **DB layer** (`smart_save_pools`): two `CHECK` constraints enforce this:
  ```sql
  constraint pool_released_le_captured  check (total_released_minor  <= total_captured_minor)
  constraint pool_reversed_le_net       check (total_reversed_minor  <= total_captured_minor - total_released_minor)
  ```
  Together these guarantee `captured - released - reversed >= 0` at all times. No DB write path can produce a negative confirmed reservation.

### A9. Pending CC never in confirmed reservations

**VERIFIED.** `calculateConfirmedReservation` (smartSave.ts:82–84):
```typescript
return pool.totalCapturedMinor - pool.totalReleasedMinor - pool.totalReversedMinor;
```
`totalPendingCcMinor` is not referenced. At the DB level, `capture_smart_save_pending_cc` increments `total_pending_cc_minor` only. `confirm_cc_smart_save` moves the amount from `total_pending_cc_minor` to `total_captured_minor`. Pending CC can never appear in confirmed without an explicit confirmation step.

### A10. Domain model implies no actual bank debits/credits

**VERIFIED.** The `SmartSaveAllocation` interface has no `accountBalanceDelta` or mutation field. `calculateSmartSaveContribution` returns a `Money | null` — it does not accept or return account state. `SmartSavePool` tracks only the virtual reservation totals. No RPC in migration 2 touches `accounts.balance_minor`. The serialization comment at the top of migration 2 explicitly states: "Smart Save NEVER modifies accounts.balance_minor."

---

## Part B: Phase 2 Database Foundation

### Files created

| File | Purpose |
|------|---------|
| `supabase/migrations/20261122000001_smart_save_tables.sql` | 6 tables + RLS + constraints + append-only trigger |
| `supabase/migrations/20261122000002_smart_save_rpcs.sql` | 5 SECURITY DEFINER RPCs with pool serialization |

### Tables

| Table | Key constraints |
|-------|----------------|
| `smart_save_configs` | UNIQUE (user_id, currency), RLS all |
| `smart_save_pools` | UNIQUE (user_id, currency), `pool_released_le_captured`, `pool_reversed_le_net`, RLS all |
| `smart_save_allocations` | UNIQUE (source_transaction_id), status CHECK, FK→transactions, RLS all |
| `smart_save_events` | UNIQUE (idempotency_key), append-only trigger (no UPDATE/DELETE), RLS select-only |
| `smart_save_outbox` | FK→events, status CHECK, RLS select-only |
| `smart_save_exclusions` | UNIQUE (user_id, transaction_id), RLS all |

### RPCs

| Function | Serialization | Description |
|----------|--------------|-------------|
| `capture_smart_save` | SELECT FOR UPDATE on pool | Bank/cash expense → confirmed allocation |
| `capture_smart_save_pending_cc` | SELECT FOR UPDATE on pool | CC expense → pending_cc allocation |
| `confirm_cc_smart_save` | SELECT FOR UPDATE on pool | pending_cc → confirmed |
| `release_smart_save` | SELECT FOR UPDATE on pool | Virtual release operation |
| `reverse_smart_save` | SELECT FOR UPDATE on pool | Refund compensating event |

All RPCs:
- Check `idempotency_key` via `smart_save_events` UNIQUE constraint before all work (safe early return)
- Lock the pool row before any write (`SELECT ... FOR UPDATE`)
- Perform advisory over-reservation check on account balance (no account lock — we never debit it)
- Write allocation, update pool totals, insert event, insert outbox in a single transaction

### Serialization investigation (B1)

**Conclusion: Smart Save does NOT need cross-service advisory locks.**

Goals uses `SELECT FOR UPDATE` on the goal + account rows.
CC uses `pg_advisory_xact_lock(hashtext(account_id::text))`.

Both of those services coordinate on `accounts.balance_minor`. Smart Save never touches `accounts.balance_minor`. Its serialization point is the `smart_save_pools` row, which no other service writes to. The `SELECT FOR UPDATE` on the pool row is sufficient to serialize all concurrent Smart Save captures for the same (user_id, currency) pair.

---

## Part C: Tests

| File | Coverage |
|------|---------|
| `packages/domain/core/src/smartSave.test.ts` | 33 domain tests (exclusion, all 4 tiers, banker's rounding midpoints, tier boundaries, multi-currency, pool calculation) |
| `supabase/tests/smart_save_smoke.sh` | DB-level invariants: config/pool uniqueness, pool constraints, event immutability, allocation uniqueness, exclusion uniqueness, RLS enabled on all 6 tables |

---

## Invariants Status

| Invariant | Enforcement | Status |
|-----------|-------------|--------|
| One config per (user_id, currency) | UNIQUE constraint | ✓ DB |
| One pool per (user_id, currency) | UNIQUE constraint | ✓ DB |
| Pool confirmed ≥ 0 | Two CHECK constraints | ✓ DB |
| Pending CC excluded from confirmed | Separate bucket, separate column | ✓ DB + Domain |
| One allocation per transaction | UNIQUE (source_transaction_id) | ✓ DB |
| Events append-only | UPDATE/DELETE triggers | ✓ DB |
| Idempotency | UNIQUE (idempotency_key) | ✓ DB |
| No bank debits | No `accounts.balance_minor` writes | ✓ All RPCs |
| Pool serialized | SELECT FOR UPDATE | ✓ All RPCs |
| Config snapshot preserved | `config_snapshot JSONB NOT NULL` | ✓ Schema |
