# MP13 Phase 2 — Engineering Verification & Corrections Report

**Date:** 2026-11-22  
**Scope:** Smart Save DB foundation (Phase 2) — security audit, corrections, and sign-off  
**Verdict:** VERIFIED WITH CORRECTIONS APPLIED

---

## Files Inspected

| File | Purpose |
|------|---------|
| `supabase/migrations/20261122000001_smart_save_tables.sql` | 6 tables + RLS + constraints + append-only trigger |
| `supabase/migrations/20261122000002_smart_save_rpcs.sql` | 5 SECURITY DEFINER RPCs (original, now superseded) |
| `supabase/migrations/20261122000003_smart_save_rpcs_security_fixes.sql` | Corrected RPCs (this phase) |
| `supabase/tests/smart_save_smoke.sh` | DB invariant smoke tests (expanded this phase) |
| `packages/domain/core/src/smartSave.ts` | Domain engine (Phase 1, verified) |
| `packages/domain/core/src/smartSave.test.ts` | 33 domain tests (Phase 1, all pass) |
| `supabase/migrations/20260825043724_functions_and_triggers.sql` | Reference: `add_goal_contribution` SECURITY DEFINER pattern |
| `supabase/migrations/20261109000007_cc_allocation_rpcs.sql` | Reference: CC RPC auth + account attribution pattern |
| `supabase/migrations/20260918000005_commitment_payment_reserve_accounts.sql` | Reference: virtual commitment reservation model |

---

## Part 1: Infrastructure Reference Verification

### Goal contributions — real debits

`add_goal_contribution` does `UPDATE accounts SET balance_minor = balance_minor - p_amount_minor`. Goal contributions **debit** `accounts.balance_minor`. This means Smart Save's advisory balance check is correct to compare against `accounts.balance_minor`: the real balance already reflects all committed goal contributions.

### CC RPCs — correct pattern for account attribution

All 4 CC RPCs (`allocate_cc_transfer`, `confirm_cc_smart_save`, `pay_specific_obligation`, `upsert_cc_obligation`) follow the same pattern:
1. Auth check: `if p_user_id <> auth.uid() then raise exception 'not_authorized'`
2. Derive `v_account_id` from `transactions` table (not from caller-supplied parameter)
3. Acquire advisory lock: `pg_advisory_xact_lock(hashtext(v_account_id::text))`

This is the correct pattern that the Phase 2 Smart Save RPCs should have followed.

### Virtual commitment reservations

Commitment reservations use `planned_commitment_occurrences.reserved_minor`. They do NOT debit `accounts.balance_minor`. This creates the cross-service advisory check gap documented below.

---

## Part 2: Reservation Safety Proof

### Authoritative sources

- **Real available funds:** `accounts.balance_minor`  
- **Virtual commitment reservations:** `planned_commitment_occurrences.reserved_minor` (NOT in account balance)
- **Smart Save confirmed pool:** `smart_save_pools.total_captured_minor - total_released_minor - total_reversed_minor`

### Lock/serialization protocol per service

| Service | Serialization | Modifies `accounts.balance_minor`? |
|---------|--------------|-------------------------------------|
| Goal contributions | `SELECT FOR UPDATE` on goal + account rows | YES — real debit |
| CC obligations | `pg_advisory_xact_lock(hashtext(account_id::text))` | NO — CC liability only |
| Smart Save | `SELECT FOR UPDATE` on `smart_save_pools` row | NO — virtual pool only |
| Commitment reservations | Application-level only | NO — `reserved_minor` column |

### Cross-service over-reservation gap

Smart Save's advisory balance check is:
```
v_confirmed + p_contribution_minor <= accounts.balance_minor
```

It does NOT subtract `planned_commitment_occurrences.reserved_minor`. This means if a user has ₹20,000 in their account and ₹15,000 in virtual commitment reservations, Smart Save will allow an ₹8,000 capture (20,000 ≥ 8,000) even though the effective free balance is only ₹5,000.

**This is explicitly acknowledged in the migration header as "best-effort / advisory."** Smart Save is a virtual reservation; it never debits the account. The user is never double-charged — only possibly "over-committed" in the display layer. Phase 3 (Safe-to-Spend integration) will add Smart Save to the display formula alongside commitment reservations, closing the gap at the presentation layer.

**Can two concurrent transactions over-reserve?** For Smart Save + Smart Save: NO. The `SELECT FOR UPDATE` on `smart_save_pools` serializes all concurrent Smart Save captures for the same (user_id, currency). For Smart Save + Commitments: YES in the virtual sense, but no actual account debit occurs. The acknowledged limitation stands.

**Goals do NOT create a gap** because they debit `accounts.balance_minor`. After a goal contribution, the balance reflects it — Smart Save's check will correctly see the reduced balance.

### Conclusion

Smart Save's internal reservation model is fully consistent and correct. Pool constraints prevent any negative confirmed reservation. Idempotency key prevents duplicate captures. The `SELECT FOR UPDATE` on the pool row is sufficient and correct serialization for Smart Save's own scope. The cross-service gap with virtual commitment reservations is a documented, intentional limitation for Phase 3.

---

## Part 3: Table Audit

All 6 tables verified against schema (`20261122000001`):

| Finding | Status |
|---------|--------|
| FK: `smart_save_allocations.source_transaction_id → transactions.id` | ✓ Correct |
| FK: `smart_save_events.allocation_id → smart_save_allocations.id` | ✓ Correct (nullable) |
| FK: `smart_save_outbox.event_id → smart_save_events.id` | ✓ Correct |
| Pool constraints: `released ≤ captured`, `reversed ≤ captured - released` | ✓ Correct |
| `total_pending_cc_minor ≥ 0` | ✓ Correct |
| Config snapshot: `config_snapshot JSONB NOT NULL` on allocations | ✓ Correct |
| `funding_account_id` on allocations | NOT PRESENT — by design. Account is derived from `source_transaction_id → transactions.account_id` at RPC time. No separate column needed; adding one would denormalize. |
| Append-only trigger on events | ✓ Correct — blocks UPDATE + DELETE from authenticated role |
| RLS enabled on all 6 tables | ✓ Confirmed |
| All allocation events include idempotency key | ✓ UNIQUE constraint |

---

## Part 4: RPC Audit Findings

### Critical findings in `20261122000002_smart_save_rpcs.sql`

| Finding | Severity | Status |
|---------|----------|--------|
| **F1:** No `auth.uid()` check in any of the 5 RPCs | Critical | Fixed in migration 3 |
| **F2:** `capture_smart_save` uses caller-supplied `p_account_id` for balance check | High | Fixed — now derived from transaction |
| **F3:** `confirm_cc_smart_save` uses caller-supplied `p_account_id` for balance check | High | Fixed — now derived from allocation → transaction |
| **F4:** `reverse_smart_save` blocks reversal of `pending_cc` allocations | Medium | Fixed — added pending_cc cancellation path |
| **F5:** Partial reversal not supported | Low | Documented as known limitation; full allocation amount only. Deferred to future migration when product requires it. |

### Auth check detail (F1)

The original 5 RPCs lacked the check at their entry point. A malicious or misconfigured caller could supply any `p_user_id` and act on that user's data. SECURITY DEFINER functions run as the function owner (bypassing RLS), making this a genuine cross-user data access vulnerability. Migration 3 adds:

```sql
if p_user_id <> auth.uid() then
  raise exception 'not_authorized' using errcode = 'P0000';
end if;
```

at the top of all 5 functions, matching the CC RPC pattern exactly.

### Account attribution (F2, F3)

Both `capture_smart_save` and `confirm_cc_smart_save` now derive the account from the transaction row rather than trusting the caller's `p_account_id`. The parameter is kept for backward compatibility but validated:
- `capture_smart_save`: reads `t.account_id` from the transaction; validates `p_account_id` matches if supplied.
- `confirm_cc_smart_save`: reads `a.source_transaction_id` from the allocation, then `t.account_id` from the transaction; validates `p_account_id` matches if supplied.

### Pending CC reversal (F4)

`reverse_smart_save` previously raised `only confirmed allocations can be reversed` for `pending_cc` status. This blocked the legitimate use case of voiding a CC expense before its CC is paid.

Fixed: added a cancellation path before the confirmed check. If `v_alloc_status = 'pending_cc'`, the function decrements `total_pending_cc_minor` from the pool (not `total_reversed_minor`), marks the allocation `reversed`, and appends a `reversed` event. This correctly unwinds the pending_cc bucket.

### Idempotency

All 5 RPCs check `idempotency_key` via `smart_save_events` UNIQUE constraint on the FIRST line after the auth check. This is correct: the early return before the pool lock is safe because idempotent re-calls should not re-execute the full lock/write sequence.

### Currency mismatch

`capture_smart_save` and `capture_smart_save_pending_cc` take `p_currency` explicitly. No cross-currency check against the transaction's account currency. This is intentional: currency is part of the pool identity; the caller is responsible for passing the correct currency. The constraint `currency ~ '^[A-Z]{3}$'` validates format only.

---

## Part 5: Event Ledger

Append-only trigger verified:
- `smart_save_events_no_update` — before UPDATE → raises exception  
- `smart_save_events_no_delete` — before DELETE → raises exception

**Can SECURITY DEFINER bypass the trigger?** No. SECURITY DEFINER changes the execution role to the function owner, but triggers fire under the calling user's role context in terms of trigger-level security. More precisely: the trigger fires for any DML on the table regardless of who initiated it. The errcode raised by the trigger (`P0001`) will propagate and abort the transaction. The protection boundary is correct for the application role. Only a superuser connecting directly to the database (outside the application) can bypass triggers — this is the same boundary as RLS bypass for superuser. It is acceptable and expected.

---

## Part 6: RLS Audit

RLS is enabled on all 6 Smart Save tables. Policies use `user_id = auth.uid()`.

For `smart_save_events` and `smart_save_outbox`, the policy is `for select` only (no INSERT/UPDATE/DELETE from client). All writes go through SECURITY DEFINER RPCs, which run as the function owner (bypassing RLS). This is correct.

Cross-user RPC isolation is enforced by the new `auth.uid()` check at the start of each RPC (migration 3), not by RLS (which is bypassed by SECURITY DEFINER). The two layers together are correct:
- RLS: blocks direct table access from client
- RPC auth check: blocks cross-user access through SECURITY DEFINER RPCs

---

## Part 7: Test Results

### Domain tests
```
 Test Files  121 passed (121)
       Tests  1365 passed (1365)
    Duration  38.2s
```
All 1365 tests pass. Smart Save domain tests (33) remain green. No regressions.

### Smoke test additions

Added to `supabase/tests/smart_save_smoke.sh`:
- **Test 10a:** `total_pending_cc_minor < 0` blocked on INSERT
- **Test 10b:** `total_pending_cc_minor < 0` blocked on UPDATE
- **Test 11a:** pending_cc formula verification (arithmetic check)
- **Test 11b:** Pool with all four counters inserts cleanly
- **Test 12:** `smart_save_allocations` has CHECK constraint (covering status enum)
- **Comment:** documents cross-user auth tests require a real Supabase auth token and cannot run in plain psql

---

## Part 8: Change List

### Migration 3 (`20261122000003_smart_save_rpcs_security_fixes.sql`)

| RPC | Auth check | Account attribution | pending_cc path |
|-----|-----------|---------------------|-----------------|
| `capture_smart_save` | Added | Fixed (derive from txn) | n/a |
| `capture_smart_save_pending_cc` | Added | n/a (no bank account) | n/a |
| `confirm_cc_smart_save` | Added | Fixed (derive via alloc→txn) | n/a |
| `release_smart_save` | Added | n/a (pool aggregate) | n/a |
| `reverse_smart_save` | Added | n/a | Added cancellation path |

All grants re-issued (identical to migration 2 — same function signatures).

### Smoke test additions

6 new test cases in `supabase/tests/smart_save_smoke.sh` (tests 10–12 plus comment).

---

## Invariants Status (updated)

| Invariant | Enforcement | Status |
|-----------|-------------|--------|
| One config per (user_id, currency) | UNIQUE constraint | ✓ DB |
| One pool per (user_id, currency) | UNIQUE constraint | ✓ DB |
| Pool confirmed ≥ 0 | Two CHECK constraints | ✓ DB |
| Pending CC excluded from confirmed | Separate bucket | ✓ DB + Domain |
| One allocation per transaction | UNIQUE (source_transaction_id) | ✓ DB |
| Events append-only | UPDATE/DELETE triggers | ✓ DB |
| Idempotency | UNIQUE (idempotency_key) | ✓ DB |
| No bank debits | No `accounts.balance_minor` writes | ✓ All RPCs |
| Pool serialized | SELECT FOR UPDATE | ✓ All RPCs |
| Config snapshot preserved | `config_snapshot JSONB NOT NULL` | ✓ Schema |
| Cross-user isolation | `p_user_id = auth.uid()` at RPC entry | ✓ Fixed in migration 3 |
| Account attribution from transaction | Derived via txn, not caller-supplied | ✓ Fixed in migration 3 |
| pending_cc reversible | Cancellation path in reverse_smart_save | ✓ Fixed in migration 3 |

---

## Known Limitations (documented, not defects)

1. **Cross-service over-reservation gap** (virtual commitments): Smart Save's advisory balance check does not subtract `planned_commitment_occurrences.reserved_minor`. Acknowledged in migration header. Phase 3 closes this at the display layer via Safe-to-Spend.

2. **Partial reversal not supported**: `reverse_smart_save` reverses the full allocation amount only. Partial reversal requires a `p_amount_minor` parameter and a new `partially_reversed` status; deferred until the product requires it.

3. **Cross-user auth tests require real Supabase auth token**: The `auth.uid() = NULL` in a plain postgres session means the auth check cannot be exercised from a psql smoke test. This requires an integration test with a real Supabase JWT. Documented in smoke test file.

---

## Next Milestone

**Phase 3: Safe-to-Spend Integration**
- Add Smart Save confirmed pool to Safe-to-Spend display formula
- Apply migration 3 to production (via Supabase MCP `apply_migration`)
- Integrate reservation query into the `getSafeToSpend` read tool
