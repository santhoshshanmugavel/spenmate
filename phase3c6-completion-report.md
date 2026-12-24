# Phase 3C.6 Completion Report — Smart Save Outbox Recovery Lifecycle

**Commit:** `6cddc15`  
**Date:** 2026-11-22  
**Verdict:** COMPLETE — L1 and L2 from Phase 3C.5 closed.

---

## 1. What Changed (Before / After)

### Before (Phase 3C.5 state)

```
capture_failed event inserted
  → smart_save_outbox row created (status=pending)
  → cron calls processFailedCaptureRetries (event-based path)
      reads get_pending_capture_retries → retries _captureTransaction
      outbox row: NEVER claimed, NEVER marked done
      result: accumulates indefinitely in 'pending'/'failed'

processing rows left by crashed workers: PERMANENTLY STRANDED
```

### After (Phase 3C.6)

```
capture_failed event inserted
  → smart_save_outbox row created (status=pending, next_retry_after=now())

cron /api/cron/smart-save-recovery (every 15 min):
  1. claim_capture_retries(50, 600 secs)
       — auto-dead-letters exhausted orphaned rows (attempts≥5, lease expired)
       — FOR UPDATE SKIP LOCKED claims pending/failed past retry window
       — reclaims expired-lease processing rows (crashed worker recovery)
       — sets status=processing, attempts++, claimed_at, lease_expires_at,
         claim_token=gen_random_uuid()
  2. processClaimedOutboxJob(serviceCtx, job) for each claimed row:
       — reads smart_save_events for event metadata
       — calls _captureTransaction(userCtx, ...)
       — on success:         mark_outbox_done(id, claim_token) → done
       — on ineligible:      mark_outbox_dead_letter(...)      → dead_letter
       — on transient error: release_outbox_claim(...)         → failed + backoff
       — on 5th attempt err: mark_outbox_dead_letter(...)      → dead_letter
  3. returns { claimed, processed, errors }
```

---

## 2. Schema Changes (migration 000013)

**New columns on `smart_save_outbox`:**

| Column | Type | Purpose |
|--------|------|---------|
| `claimed_at` | `timestamptz` | When the current worker claimed this row |
| `lease_expires_at` | `timestamptz` | Deadline for lease; expired → recoverable |
| `claim_token` | `uuid` | Worker identity; must match on completion |
| `last_error` | `text` | Last failure message (truncated to 500 chars) |
| `next_retry_after` | `timestamptz DEFAULT now()` | Earliest time for next claim |

**New index:** `(status, attempts, next_retry_after)` WHERE `status IN ('pending','failed','processing')` — replaces the old `(status, attempts)` partial index.

**Rewritten RPCs (SECURITY DEFINER, service_role only):**

| Function | Signature | Purpose |
|----------|-----------|---------|
| `claim_capture_retries` | `(p_batch_size int, p_lease_seconds int)` | Atomic batch claim with SKIP LOCKED + lease |
| `mark_outbox_done` | `(p_outbox_id uuid, p_claim_token uuid)` | Mark done, verify ownership |
| `mark_outbox_dead_letter` | `(p_outbox_id uuid, p_claim_token uuid, p_error text)` | Permanent failure, store error |
| `release_outbox_claim` | `(p_outbox_id uuid, p_claim_token uuid, p_error text)` | Backoff release to failed |

---

## 3. Worker Ownership and Lease Design

**Claim token:** `gen_random_uuid()` generated at claim time, stored in `claim_token`. Every completion call (`mark_outbox_done`, `mark_outbox_dead_letter`, `release_outbox_claim`) includes the token and the UPDATE is a no-op if the token doesn't match — a stale worker that was reclaimed by another worker cannot accidentally complete the job.

**Lease recovery:** `claim_capture_retries` reclaims any `processing` row where `lease_expires_at < now()`. Default lease = 600 seconds. A crashed worker's row is recoverable after 10 minutes without any manual intervention.

**Exponential backoff:** `release_outbox_claim` sets:
```sql
next_retry_after = now() + LEAST(power(2, attempts - 1) * interval '1 minute', interval '30 minutes')
```
Retry schedule: 1 min → 2 min → 4 min → 8 min → dead_letter on 5th attempt.

**Dead-letter auto-cleanup:** Before claiming new rows, `claim_capture_retries` dead-letters any `processing` row with `attempts >= 5` and an expired lease. This prevents permanently stuck exhausted rows.

---

## 4. Cron Execution Flow

```
GET/POST /api/cron/smart-save-recovery
  Auth: Bearer CRON_SECRET (unchanged from 3C.5)

  createServiceRoleSupabaseClient()
  → claimCaptureRetries(serviceClient, 50, 600)
      → RPC claim_capture_retries(50, 600)
         Step 1: auto-dead-letter exhausted orphaned rows
         Step 2: FOR UPDATE SKIP LOCKED → claim batch
         Returns: ClaimedOutboxJob[]

  for each job:
    → processClaimedOutboxJob(serviceCtx, job)
        → getSmartSaveEvent(client, event_id)
        → _captureTransaction(userCtx, transactionId, accountId, amountMinor, currency)
        → mark_outbox_done | mark_outbox_dead_letter | release_outbox_claim

  Response: { claimed: N, processed: N, errors: N }
```

---

## 5. TypeScript Files Changed

| File | Change |
|------|--------|
| `packages/domain/infra/src/smartSaveRepo.ts` | Added `SmartSaveEvent`, `ClaimedOutboxJob` interfaces; `getSmartSaveEvent`, `claimCaptureRetries`, `markOutboxDone`, `markOutboxDeadLetter`, `releaseOutboxClaim` |
| `packages/domain/infra/src/index.ts` | Exported new types and functions |
| `packages/domain/application/src/commands/smartSave.ts` | Added `MAX_OUTBOX_ATTEMPTS = 5`, `processClaimedOutboxJob` function |
| `packages/domain/application/src/index.ts` | Exported `processClaimedOutboxJob`, `claimCaptureRetries`, `ClaimedOutboxJob` |
| `apps/web/app/api/cron/smart-save-recovery/route.ts` | Rewrote to claim-based path; kept CRON_SECRET auth and 15-min schedule |

---

## 6. Integration Tests (L1–L12)

File: `supabase/tests/smart_save_outbox_lifecycle.sh`

| Test | Assertion |
|------|-----------|
| L1 | Failed capture → outbox row created with `status=pending` |
| L2 | `claim_capture_retries` → `status=processing`, `claim_token` set, `lease_expires_at` in future, `attempts` incremented |
| L3 | `mark_outbox_done` with correct token → `status=done` |
| L4 | `release_outbox_claim` → `status=failed`, `attempts` incremented, `next_retry_after` in future, `last_error` stored |
| L5 | 5th attempt → `mark_outbox_dead_letter` → `status=dead_letter` |
| L6 | Second `claim_capture_retries` call does not re-claim a live `processing` row |
| L7 | Backdating `lease_expires_at` → second claim reclaims the row; `claim_token` changes |
| L8 | Old `claim_token` from before reclaim → `mark_outbox_done` is no-op; row stays `processing` with new token |
| L9 | Claiming then marking done → second `claim_capture_retries` does not return the done row |
| L10 | Row with `next_retry_after` in future is not claimed; row past threshold is claimed |
| L11 | Row with `status=done` is not returned by `claim_capture_retries` |
| L12 | Crashed worker (backdated lease) → row reclaimed on next `claim_capture_retries` call |

**Run:** `bash supabase/tests/smart_save_outbox_lifecycle.sh`  
(Requires local Supabase running with all migrations including 000013 applied.)

---

## 7. Migration Application

Migration 000013 is in `supabase/migrations/20261122000013_smart_save_outbox_lease.sql`.

**Apply locally:**
```bash
npx supabase db push --local
```

**Apply to production** (after local verification):
```bash
npx supabase db push --db-url "$SUPABASE_DB_URL"
```

The migration handles existing rows:
- Sets `next_retry_after = now()` for all rows where it is NULL.
- Moves orphaned `processing` rows (no `claimed_at`) to `failed` so they are retried.
- Drops old 1-argument function signatures (they error at runtime with wrong arity).

---

## 8. Remaining Limitations

1. **Migration not applied to local/production DB.** Tests require `supabase db push` to run. No deployment has been attempted as per spec constraints.
2. **TypeScript tests (Vitest) not written.** The spec requested DB-level integration tests (bash/psql), which are provided. Unit tests for `processClaimedOutboxJob` covering TypeScript-level branches are absent.
3. **`smart_save_outbox` not in `generated/database.types.ts`.** All new repo functions use the `raw(client)` escape hatch. Types will narrow after `supabase gen types typescript` is re-run against the updated schema.
4. **No concurrency stress test.** L6 is verified sequentially (two claim calls, not two concurrent transactions). True concurrent SKIP LOCKED verification requires a pgTAP test with `pg_advisory_lock` or two simultaneous psql sessions.
5. **`processFailedCaptureRetries` still exists.** The event-based retry path is preserved for lazy in-flight retries triggered by `captureExpenseSmartSave`. The cron route no longer calls it; the two paths are now orthogonal (event-based for in-band, outbox-based for cron recovery).
