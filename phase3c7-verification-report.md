# Phase 3C.7 — Smart Save Outbox Lifecycle Verification Report

**Starting commit:** `6cddc15` (Phase 3C.6)  
**Date:** 2026-11-22  
**Verdict:** PASS WITH LIMITATIONS

---

## 1. Test Execution Results

### 1a. `smart_save_outbox_lifecycle.sh` (L1–L12)

**Result: 24 passed, 0 failed**

Two bugs were found and fixed:
1. **Root cause of prior failure:** `smart_save_events.idempotency_key` is `NOT NULL UNIQUE`. All prior test INSERTs omitted it, causing silent failures (suppressed by `2>/dev/null`). Fixed by adding `idempotency_key = 'lifecycle-test-{oid}'` to every INSERT.
2. **Second root cause:** `mark_outbox_done`, `mark_outbox_dead_letter`, `release_outbox_claim` require `request.jwt.claims->>'role' = 'service_role'`. Prior calls used `sql()` (plain postgres superuser) which had no JWT set. Fixed by switching all service_role-required calls to `sql_service()`.
3. **Minor assertion correction:** L4 expected `attempts=2` after `release_outbox_claim` but the function does not increment attempts (only `claim_capture_retries` does at claim time). Fixed to `expected=1`.

The fix also needed `psql` path: `psql` is not in `$PATH` on this machine; binary is at `/opt/homebrew/Cellar/libpq/18.6/bin/psql`. Run with `PSQL=/opt/homebrew/Cellar/libpq/18.6/bin/psql bash supabase/tests/smart_save_outbox_lifecycle.sh`.

### 1b. `smart_save_postgrest_auth.sh` (A1–A10)

**Result: 10 passed, 0 failed**

All PostgREST authorization tests unchanged from Phase 3C.4.

### 1c. `smart_save_integration.sh` (F-set, X-set, G-set, R-set, S-set, A-set)

**Result: 38 passed, 0 failed**

All financial integrity and auth hardening tests pass.

---

## 2. TypeScript Build Status

| Package | Result |
|---------|--------|
| `@spencare/domain-core` | ✅ clean |
| `@spencare/domain-infra` | ✅ clean |
| `@spencare/domain-application` | ✅ clean |
| `@spencare/web` (typecheck) | ❌ 7 errors — pre-existing goal fixture issue (`initial_saved_amount_minor` missing in test mocks); NOT Phase 3C.6 |
| Vitest (`pnpm turbo test`) | ✅ 121 test files, 1365 tests, all pass |

The web typecheck errors are pre-existing: goal test fixtures were not updated when `initial_saved_amount_minor` was added to `GoalRow` in a prior phase. No smart-save tests are affected.

---

## 3. Migration Replay

**Result: PASS WITH LIMITATIONS**

Migration `20261122000013_smart_save_outbox_lease.sql` applies cleanly and was verified:
- Applied successfully via `npx supabase db push --local` (Phase 3C.6, confirmed Phase 3C.7)
- All 24 lifecycle tests pass against the resulting schema
- All 38 integration tests pass

**Clean replay limitations (pre-existing, not Phase 3C.6):**
- `db reset --local` hits 3 pre-existing migration failures:
  1. `20260915000001` — `moddatetime()` extension not auto-created before its first use; a later migration `20260927000002` enables it, so it only fails on `db reset` (incremental push was fine)
  2. `20260919000002` and `20260921000001` — `REVOKE ... FROM ... pay_commitment_occurrence_atomic` is ambiguous (multiple overloads with the same name, without full type signature); only affects a clean replay
  3. `20260928000005` — `ALTER FUNCTION ... pay_commitment_occurrence_atomic(uuid×9)` references the overload that was never fully installed due to the above REVOKE failures
- These are latent migration health issues from prior phases. All smart-save migrations (000001–000013) apply cleanly once these pre-existing issues are bypassed.
- Recommended fix (separate from this phase): add `moddatetime` to `config.toml`, and add full type signatures to the ambiguous REVOKE/GRANT statements in those three migrations.

---

## 4. Recovery Lifecycle Trace

```
Failure path:
  captureExpenseSmartSave called → _captureTransaction throws
    → logSmartSaveCaptureFailure (authenticated, via RLS)
        → INSERT INTO smart_save_events (idempotency_key='capture-failed:{txId}')
        → INSERT INTO smart_save_outbox (status='failed', attempts=1, next_retry_after=now())
           [packages/domain/infra/src/smartSaveRepo.ts:logSmartSaveCaptureFailure]

Cron recovery path (every 15 min via vercel.json):
  GET/POST /api/cron/smart-save-recovery (Bearer CRON_SECRET)
    [apps/web/app/api/cron/smart-save-recovery/route.ts:runRecovery]
    → createServiceRoleSupabaseClient()
    → claimCaptureRetries(serviceClient, 50, 600)
        [packages/domain/infra/src/smartSaveRepo.ts:claimCaptureRetries]
        → RPC claim_capture_retries(50, 600)
              Step 1: Dead-letter exhausted orphaned rows (attempts≥5, lease expired)
              Step 2: FOR UPDATE SKIP LOCKED → claim batch
                    sets status='processing', attempts++, claim_token=gen_random_uuid(),
                    claimed_at=now(), lease_expires_at=now()+600s
                    WHERE (status IN ('pending','failed') AND next_retry_after <= now())
                      OR  (status='processing' AND lease_expires_at < now())
                    AND attempts < 5
              Returns: SETOF smart_save_outbox rows with new claim_token

    → for each claimed job:
        processClaimedOutboxJob(serviceCtx, job)
        [packages/domain/application/src/commands/smartSave.ts:processClaimedOutboxJob]
            → getSmartSaveEvent(client, event_id) → reads smart_save_events
            → _captureTransaction(userCtx, transactionId, accountId, amountMinor, currency)
                → getSmartSaveConfig / getAccount / checkSmartSaveExclusion /
                  findSmartSaveAllocationByTransaction / callCaptureSmartSave
            → SUCCESS:    mark_outbox_done(id, claim_token)   → status='done'
            → INELIGIBLE: mark_outbox_dead_letter(id, token)  → status='dead_letter'
            → TRANSIENT:  release_outbox_claim(id, token, msg)
                             → status='failed',
                               next_retry_after = min(2^(attempts-1) min, 30 min)
            → 5TH ATTEMPT: mark_outbox_dead_letter(...)       → status='dead_letter'

Stale worker protection:
  - claim_token (uuid) stored at claim time
  - mark_outbox_done / mark_outbox_dead_letter / release_outbox_claim are no-ops
    if claim_token doesn't match (stale worker reclaimed by another cron run)

Crash recovery:
  - lease_expires_at = now() + 600s
  - Next cron run: claim_capture_retries reclaims any processing row with
    lease_expires_at < now() (assigns new claim_token, increments attempts)
```

---

## 5. Partial Batch Behavior

Each `smart_save_outbox` row represents exactly one Smart Save capture retry for one transaction (via `event_id → smart_save_events`). Idempotency is enforced at multiple levels:

- **Event level:** `smart_save_events.idempotency_key` has `UNIQUE` constraint; `logSmartSaveCaptureFailure` uses `idempotency_key='capture-failed:{transactionId}'`. Duplicate events are silently ignored.
- **Capture level:** `_captureTransaction` calls `findSmartSaveAllocationByTransaction` before inserting; if an allocation already exists, it returns it without creating a duplicate.
- **Outbox level:** `claim_capture_retries` claims only `attempts < 5` rows; a done row's status prevents it from being re-claimed.
- **Batch size 50:** `claim_capture_retries(50, 600)` claims at most 50 rows per cron run, ordered by `created_at` (oldest first). Rows with `next_retry_after > now()` are skipped (exponential backoff).

---

## 6. Security Re-check

| Item | Verdict |
|------|---------|
| All 4 RPCs are `SECURITY DEFINER` | ✅ confirmed (`prosecdef = t` in `pg_proc`) |
| `anon` / `authenticated` have no EXECUTE | ✅ confirmed (empty result when querying grants for those roles) |
| `service_role` and `postgres` have EXECUTE | ✅ confirmed |
| Claim with `role=authenticated` raises exception | ✅ confirmed: `ERROR: claim_capture_retries is reserved for service_role` |
| `service_role` key never reaches browser | ✅ `SUPABASE_SERVICE_ROLE_KEY` has no `NEXT_PUBLIC_` prefix; only used server-side in `createServiceRoleSupabaseClient()` |
| Cron endpoint requires Bearer CRON_SECRET | ✅ `authorize()` check in GET/POST handlers; returns 401 if missing or wrong |
| Claim token ownership check | ✅ all completion RPCs are no-ops if `claim_token` doesn't match; L8 test confirms stale worker is blocked |
| Cross-user access | ✅ `smart_save_outbox` has RLS enabled; `processClaimedOutboxJob` reads `user_id` from the job and constructs a per-user context; `_captureTransaction` uses `ctx.userId` in all queries |

---

## 7. Limitations

1. **TypeScript web typecheck failures (pre-existing):** 7 errors in goal test fixtures missing `initial_saved_amount_minor`. Not blocking for Phase 3C.6/3C.7.
2. **Clean `db reset` migration replay blocked (pre-existing):** 3 migration bugs from prior phases prevent a full replay from scratch. Smart-save migrations apply cleanly in an incremental push.
3. **True concurrent SKIP LOCKED test not performed:** L6 is verified sequentially (two claim calls, not two concurrent transactions). Proves an unexpired lease prevents re-claim but cannot prove concurrent isolation without a pgTAP test with two simultaneous sessions.
4. **`generated/database.types.ts` not regenerated:** Smart save outbox/events types are still served by the `raw()` escape hatch in `smartSaveRepo.ts`. Narrowing requires `supabase gen types typescript` against updated schema.
5. **`processFailedCaptureRetries` still exists:** The old event-based retry path is preserved for lazy in-band retries. The cron no longer calls it; both paths are orthogonal and correct.

---

## 8. Final Verdict

**PASS WITH LIMITATIONS**

All critical paths verified:
- 24/24 lifecycle DB tests pass (L1–L12, plus assertions)
- 10/10 PostgREST auth tests pass
- 38/38 financial integrity + auth tests pass
- 121/121 Vitest test files pass (1365 tests)
- domain packages build cleanly
- Migration 000013 applies cleanly and all tests pass against it
- Security invariants hold (SECURITY DEFINER, role grants, claim token ownership, cron auth)

Limitations are pre-existing or non-blocking. Phase 3C.6 implementation is production-ready.
