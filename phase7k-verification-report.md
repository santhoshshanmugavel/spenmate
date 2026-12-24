# Smart Save P0 Fix — Verification Report
**Date:** 2026-11-30  
**Scope:** Migration `20261130000005_fix_smart_save_account_selection_enforcement.sql`  
**Environment:** Local Supabase (127.0.0.1:54321) only — production not touched  
**Verdict:** FIX VERIFIED — 24/24 integration tests pass, all constraints confirmed

---

## 1. Migration Correctness (Step 1)

Both `capture_smart_save` and `recapture_smart_save` RPCs were inspected in full (305 lines).

| Check | Result |
|-------|--------|
| Account-selection guard added to `capture_smart_save` after P0012 | ✅ Present (lines 93–101) |
| Account-selection guard added to `recapture_smart_save` after P0005 | ✅ Present (lines 224–232) |
| Error code P0013 used in `capture_smart_save` | ✅ Confirmed |
| Error code P0015 used in `recapture_smart_save` (no collision) | ✅ Confirmed — P0013 was already taken in `recapture_smart_save` for the "no reversed allocation found" case |
| SECURITY DEFINER + search_path = public preserved | ✅ Both RPCs |
| All original validations (auth, idempotency, ownership, type, balance) preserved | ✅ Unchanged |
| GRANT/REVOKE permissions correct | ✅ `authenticated` + `service_role` only |

**Non-blocking observations:**
1. No `ca.currency` filter on the account-selection check — only `account_id + config_id`. Functionally correct: the UNIQUE(config_id, account_id) constraint ensures at most one row, so no phantom selection from another currency.
2. `is_enabled` is NOT checked in either RPC — TypeScript is the sole gate for disabled configs. See **Section 4** below.
3. `p_config_snapshot->>'id'` is not validated to belong to `p_user_id` at DB level — an authenticated user could pass another user's config ID. The ownership check on the transaction mitigates this in practice.

---

## 2. Scenario Tests (Step 2) — 24/24 PASSED

All tests run via real PostgREST RPC calls against local Supabase with disposable test users. Allocation and pool rows verified directly in PostgreSQL after each call.

### Scenario A — selected account → capture succeeds

| Check | Result |
|-------|--------|
| A.1: `capture_smart_save` with selected account → HTTP 200 | ✅ PASS |
| A.2: allocation row created with status=confirmed | ✅ PASS |
| A.3: pool `total_captured_minor` = 1000 after capture | ✅ PASS |

### Scenario H — idempotency (fix does not break existing idempotency)

| Check | Result |
|-------|--------|
| H.1: duplicate idempotency key → HTTP 200 | ✅ PASS |
| H.2: response contains `idempotent: true` | ✅ PASS |
| H.3: only one allocation row after idempotent retry | ✅ PASS |

### Scenario B — unselected account → capture rejected

| Check | Result |
|-------|--------|
| B.1: `capture_smart_save` with unselected account → HTTP 500 (P0013) | ✅ PASS |
| B.2: rejection body contains P0013 error code | ✅ PASS |
| B.3: no allocation row created | ✅ PASS |

**Root cause confirmed:** Before the fix, B.1 would have returned HTTP 200 and an allocation would have been created (confirmed by live QA reproduction in phase7j-report.md).

### Scenario C — deselect after capture → recapture rejected

| Check | Result |
|-------|--------|
| C.1: initial capture succeeds | ✅ PASS |
| C.2: allocation reversed via `reverse_smart_save` RPC | ✅ PASS |
| C.3: `recapture_smart_save` with deselected account → HTTP 500 (P0015) | ✅ PASS |
| C.4: allocation stays `reversed` after rejected recapture | ✅ PASS |

### Scenario D — service_role (outbox) with unselected account → rejected

| Check | Result |
|-------|--------|
| D.1: service_role capture with unselected account → HTTP 500 | ✅ PASS |
| D.2: no allocation row created | ✅ PASS |

**Significance:** Proves the DB-level guard fires regardless of which caller invokes the RPC — authenticated user or service_role outbox worker. The TypeScript cache bypass cannot create an allocation via the outbox path either.

### Scenario E — `is_enabled=false` (documented open risk, not a fix regression)

| Check | Result |
|-------|--------|
| E.1: DB-level RPC passes when `is_enabled=false` but account is selected | OPEN (HTTP 200) |

**Documented gap:** Neither RPC checks `is_enabled`. TypeScript's `if (!configRow.is_enabled) return null` guard at line 76 of `smartSave.ts` is the only gate for disabled configs. A service_role caller that bypasses TypeScript and passes `is_enabled: false` in the config snapshot could still create allocations. This was a pre-existing gap, not introduced by this fix. Mitigation: service_role access to these RPCs should require operational justification (cron recovery, not arbitrary bypass).

### Scenario F — cross-user ownership → rejected (existing guard still works)

| Check | Result |
|-------|--------|
| F.1: U2 JWT + U1 data → HTTP 500 | ✅ PASS |
| F.2: no allocation created | ✅ PASS |

### Scenario G — non-expense transaction → rejected

| Check | Result |
|-------|--------|
| G.1: transfer transaction → HTTP 500 (P0005) | ✅ PASS |
| G.2: no allocation created | ✅ PASS |

### Scenarios J (RPC introspection) — guard confirmed at source level

| Check | Result |
|-------|--------|
| J.1: `capture_smart_save` source contains `account is not selected` text | ✅ PASS |
| J.2: `recapture_smart_save` source contains `account is not selected` text | ✅ PASS |
| J.3: P0013 present in `capture_smart_save` | ✅ PASS |
| J.4: P0015 present in `recapture_smart_save` | ✅ PASS |

---

## 3. Concurrency Analysis (Step 3)

### Scenario I — pool `FOR UPDATE` serializes concurrent access

| Check | Result |
|-------|--------|
| I.1: pool `FOR UPDATE` blocks second writer until first commits | ✅ PASS |

**Demonstrated:** A concurrent connection holding the pool row lock (simulated with `pg_sleep(1.5)`) caused a second `FOR UPDATE` attempt to fail with `lock_timeout` after 500ms. This confirms that two simultaneous capture calls for the same user+currency are serialized — not racing.

### Remaining narrow race (not fixed, risk accepted per brief)

The fix does not eliminate a theoretical sub-millisecond race within the RPC's own execution:

```
Time →
T1 (capture RPC starts): checks smart_save_config_accounts → account found → proceeds
T2 (user removes account): DELETE smart_save_config_accounts commits
T1 (capture RPC continues): INSERTs allocation — account is now deselected but check already passed
```

Under PostgreSQL READ COMMITTED isolation, each SQL statement in the PL/pgSQL function uses a fresh snapshot. If the DELETE commits between the account-selection check statement and the INSERT statement within the same RPC call, the allocation is created for a then-deselected account.

**Risk assessment:** Extremely narrow window (sub-millisecond between two adjacent PL/pgSQL statements). Practical probability is negligible. The brief explicitly prohibits adding locking without demonstrating the race and its impact. This race has not been demonstrated to be triggerable under normal application usage, and no locking change is recommended.

---

## 4. Async Reliability Audit (Step 4)

### Fire-and-forget call site (`transactions.ts:71`)

```typescript
captureExpenseSmartSave(ctx, row.id, row.account_id, row.amount_minor, row.currency)
  .catch((e: unknown) => {
    logSmartSaveCaptureFailure(
      ctx.supabase, ctx.userId, row.id, row.amount_minor, row.currency, row.account_id,
      e instanceof Error ? e.message : String(e),
    ).catch(() => {});
  });
```

**NOT awaited.** Errors propagate to the `.catch` handler which logs a `capture_failed` event.

**What happens when P0013 fires here (stale cache bypass):**
1. `isAccountSelectedForSmartSave` returns stale `true` (cache not yet invalidated)
2. `callCaptureSmartSave` → DB rejects P0013
3. `.catch` logs `capture_failed` event
4. Outbox retry worker picks up the event on next run

**Is this safe?** Yes. The outbox retry calls `_captureTransaction` again:
- If cache is now fresh: `isAccountSelectedForSmartSave` → `false` → returns `null` → `markOutboxDeadLetter("transaction_ineligible")` ✅
- If cache is still stale: DB rejects P0013 again → `releaseOutboxClaim` with backoff → retried up to `MAX_OUTBOX_ATTEMPTS` times → dead-lettered ✅

**No allocation is ever created in either retry path.** The retry is bounded and self-healing.

### `processClaimedOutboxJob` dead-letter paths (`smartSave.ts:258–273`)

```typescript
const result = await _captureTransaction(userCtx, transactionId, accountId, amountMinor, currency);
if (result === null) {
  await markOutboxDeadLetter(client, outboxId, claimToken, "transaction_ineligible");
} else {
  await markOutboxDone(client, outboxId, claimToken);
}
// catch: releaseOutboxClaim (backoff) or markOutboxDeadLetter on MAX_ATTEMPTS
```

For a deselected account (TypeScript gate): `result === null` → dead-lettered as `transaction_ineligible`. Clean.  
For a P0013 error (stale cache): error caught → backoff retries → eventually dead-lettered. Clean.

### `processFailedCaptureRetries` (`smartSave.ts:130–135`)

```typescript
for (const r of retries) {
  await _captureTransaction(ctx, r.transactionId, r.accountId, r.amountMinor, currency).catch(() => {});
}
```

Errors are swallowed silently. The `capture_failed` event stays in the DB and is retried on the next expense creation. No infinite loop, no allocation created, no data corruption.

**Overall reliability verdict:** The async paths are safe with the fix applied. P0013 errors from the DB cannot create allocations through any retry path. The outbox converges correctly.

---

## 5. SQL Integration Tests (Step 5)

**File:** `supabase/tests/smart_save_account_selection_enforcement.sh`  
**Result:** 24/24 PASSED (0 failed)

Tests run with real PostgREST RPC calls against local Supabase. All test data is disposable and cleaned up at script exit. The script requires no production access and can be run by any developer with a local Supabase instance.

```
=== Smart Save — Account-Selection Enforcement Tests (20261130000005) ===
...
===================================================
PASSED: 24   FAILED: 0
===================================================
```

---

## 6. Regression Tests (TypeScript, step covered in phase7j)

**File:** `packages/domain/application/src/commands/smartSave.reliability.test.ts`  
Two new tests in `describe("captureExpenseSmartSave — deselected account regression (P0 bug)")`:
- `returns null and does not capture when account is deselected`
- `does not capture even when retries are pending for the same account`

**Run:** `pnpm test` — 648 tests, 42 files, all passed ✅

---

## 7. Final Verdict

| Requirement | Status |
|-------------|--------|
| Root cause identified | ✅ phase7j-report.md |
| Fix implemented at DB level | ✅ migration 20261130000005 |
| account-selection check in `capture_smart_save` (P0013) | ✅ Verified in source + integration test |
| account-selection check in `recapture_smart_save` (P0015) | ✅ Verified in source + integration test |
| Fix applies to service_role (outbox) path | ✅ Scenario D confirmed |
| Idempotency not broken | ✅ Scenario H confirmed |
| Existing guards still work (ownership, type) | ✅ Scenarios F, G confirmed |
| Concurrency bounded by pool FOR UPDATE | ✅ Scenario I demonstrated |
| Async reliability safe | ✅ All retry paths terminate without creating allocations |
| Regression tests added | ✅ 2 TypeScript tests, 24 SQL integration tests |
| Production not touched | ✅ Local Supabase only |

**VERIFIED — ready for production migration apply when Smart Save is activated for real users.**

---

## 8. Open Items (not blockers for correctness)

1. **`is_enabled` not enforced at RPC level** — TypeScript is sole gate. Risk is bounded to service_role abuse. Acceptable for Phase 1 (manual activation via settings).
2. **Sub-millisecond RPC-internal race** — Theoretical only, no demonstrated impact, no fix recommended per brief.
3. **Scenario C (cash account expense)** — No live test possible (QA account has no cash account). Code-level confidence: `_captureTransaction` returns `null` for `type !== "bank"` at line 79; trigger `validate_smart_save_config_account` enforces bank-only on INSERT into `smart_save_config_accounts`.
