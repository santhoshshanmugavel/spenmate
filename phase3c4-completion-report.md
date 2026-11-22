# MP13 Phase 3C.4 — Completion Report
**Date:** 2026-11-22  
**Verdict: VERIFIED**

---

## Summary

Phase 3C.4 closes the security and reliability gaps identified in Phase 3C.3. All five core Smart Save RPCs are hardened against NULL auth bypass and cross-user escalation. An autonomous capture recovery worker with safe concurrent claiming is now operational. All regression tests pass.

---

## Part 1 — RPC Security Hardening

**Migration:** `supabase/migrations/20261122000011_smart_save_rpc_hardening.sql`

All five core RPCs and two helper RPCs were rewritten with the following auth pattern:

```sql
v_caller_role := coalesce(current_setting('request.jwt.claims', true)::jsonb->>'role', '');
if v_caller_role != 'service_role' then
  if auth.uid() is null then
    raise exception 'not_authenticated' using errcode = 'P0000';
  end if;
  if p_user_id is distinct from auth.uid() then
    raise exception 'not_authorized' using errcode = 'P0000';
  end if;
end if;
```

**Functions hardened:** `capture_smart_save`, `capture_smart_save_pending_cc`, `confirm_cc_smart_save`, `release_smart_save`, `reverse_smart_save`, `get_pending_capture_retries`, `log_smart_save_capture_failure`

**Fixes applied:**
1. NULL auth bypass — `IS DISTINCT FROM` treats NULL as a distinguishable value; `<>` does not
2. Service_role bypass — cron workers can call without user JWT
3. Grant revocation — `REVOKE EXECUTE FROM PUBLIC, anon`
4. Explicit grant — `GRANT EXECUTE TO authenticated, service_role`

**Verified grant state (live DB query):**

| Function | Grantees |
|---|---|
| capture_smart_save | authenticated, postgres, service_role |
| capture_smart_save_pending_cc | authenticated, postgres, service_role |
| confirm_cc_smart_save | authenticated, postgres, service_role |
| release_smart_save | authenticated, postgres, service_role |
| reverse_smart_save | authenticated, postgres, service_role |
| get_pending_capture_retries | authenticated, postgres, service_role |
| log_smart_save_capture_failure | authenticated, postgres, service_role |
| claim_capture_retries | postgres, service_role (no authenticated) |
| mark_outbox_done | postgres, service_role (no authenticated) |
| mark_outbox_dead_letter | postgres, service_role (no authenticated) |

`anon` appears in no row. ✓

---

## Part 2 — PostgREST Auth Integration Tests

**Test file:** `supabase/tests/smart_save_postgrest_auth.sh`  
**Result: 10/10 PASS**

| Test | Description | Result |
|---|---|---|
| A1 | capture_smart_save — no auth header → 401 | PASS |
| A2 | capture_smart_save — anon role → 401 | PASS |
| A3 | capture_smart_save — correct user → 200 | PASS |
| A4 | capture_smart_save — cross-user (U2→U1) → rejected | PASS |
| A5 | capture_smart_save — service_role bypass reachable | PASS |
| A6 | release_smart_save — no auth → 401 | PASS |
| A7 | release_smart_save — anon → 401 | PASS |
| A8 | release_smart_save — authenticated passes auth gate | PASS |
| A9 | release_smart_save — cross-user rejected | PASS |
| A10 | reverse_smart_save — cross-user rejected | PASS |

Tests issue real HTTP requests to `http://127.0.0.1:54321/rest/v1/rpc/...` using Python3-generated HS256 JWTs. No psql shortcuts — the full PostgREST auth stack is exercised.

---

## Part 3 — Autonomous Capture Recovery

### Migration: `supabase/migrations/20261122000012_smart_save_outbox_worker.sql`

1. **`dead_letter` status** — outbox rows that exhaust 5 attempts are permanently failed; constraint updated to allow the new value
2. **`claim_capture_retries(p_batch_size)`** — atomically claims pending/failed outbox rows via `SKIP LOCKED`; sets `status='processing'`, increments `attempts`, updates `last_attempted_at`; service_role only
3. **`mark_outbox_done` / `mark_outbox_dead_letter`** — service_role-only finalization functions
4. **`auto_done_on_capture` trigger** — AFTER INSERT on `smart_save_events`; when a `captured` event is inserted, marks all `failed`/`processing` outbox rows for the same user+transaction as `done` automatically; prevents ghost retries when a direct call succeeds

### Cron route: `apps/web/app/api/cron/smart-save-recovery/route.ts`

- Authenticates via `CRON_SECRET` Bearer token
- Queries outbox for `pending`/`failed` rows with `attempts < 5`
- Builds deduplicated `(user_id, currency)` pairs
- Calls `processFailedCaptureRetries` per pair with service-role `AuthContext`
- Returns `{ processed, errors }`
- Both GET (Vercel cron) and POST (manual trigger) handlers

### Schedule: `apps/web/vercel.json`

```json
{
  "path": "/api/cron/smart-save-recovery",
  "schedule": "*/15 * * * *"
}
```

---

## Part 4 — Migration Consistency Audit

**Files checked:** `supabase/migrations/20261122000001` through `20261122000012`

| File | DB Entry | Status |
|---|---|---|
| 20261122000001_smart_save_tables.sql | smart_save_tables | ✓ Applied |
| 20261122000002_smart_save_rpcs.sql | smart_save_rpcs | ✓ Applied |
| 20261122000003_smart_save_rpcs_security_fixes.sql | smart_save_rpcs_security_fixes | ✓ Applied |
| 20261122000004_smart_save_reservation_check.sql | smart_save_reservation_check | ✓ Applied |
| 20261122000005_reservation_protocol.sql | reservation_protocol | ✓ Applied |
| 20261122000006_goal_advisory_lock.sql | goal_advisory_lock | ✓ Applied |
| 20261122000007_reserve_commitment_fix.sql | reserve_commitment_fix | ✓ Applied |
| 20261122000008_goal_initial_saved.sql | 20261122000008_goal_initial_saved | ✓ Applied |
| 20261122000009_smart_save_capture_failure.sql | 20261122000009_smart_save_capture_failure | ✓ Applied |
| 20261122000010_smart_save_auth_hardening.sql | smart_save_auth_hardening | ✓ Applied |
| 20261122000011_smart_save_rpc_hardening.sql | smart_save_rpc_hardening | ✓ Applied |
| 20261122000012_smart_save_outbox_worker.sql | smart_save_outbox_worker | ✓ Applied |

No gaps. All 12 migrations applied to local DB. Ordering is chronological. No migration has been edited after application.

---

## Part 5 — Regression Testing

### Vitest (unit + component)
```
1365 tests passed, 0 failed
```

### DB integration tests
```
supabase/tests/smart_save_integration.sh
38/38 PASS
```

The integration test suite required updates after migration 000011 hardened the RPCs:
- 6 direct `sql()` calls to core RPCs replaced with `sql_as_user()` (injects proper JWT claims)
- Scenario S3 needed user-variable swap: `U="$SU"` before call, restored after

---

## Deliverables

| Artifact | Description |
|---|---|
| `supabase/migrations/20261122000011_smart_save_rpc_hardening.sql` | Hardened all 7 Smart Save RPCs |
| `supabase/migrations/20261122000012_smart_save_outbox_worker.sql` | Outbox worker infra + auto-done trigger |
| `apps/web/app/api/cron/smart-save-recovery/route.ts` | Autonomous recovery cron route |
| `apps/web/vercel.json` | Added `*/15 * * * *` smart-save-recovery cron |
| `supabase/tests/smart_save_postgrest_auth.sh` | 10 PostgREST HTTP auth tests |
| `supabase/tests/smart_save_integration.sh` | Updated to use `sql_as_user()` for hardened RPCs |

---

## Verdict: VERIFIED

All six parts of the Phase 3C.4 spec are complete and verified:
- Security hardening: live DB confirms `anon` excluded from all Smart Save RPCs
- Auth tests: 10/10 pass via real HTTP (not psql shortcuts)
- Recovery worker: migrations applied, trigger active, cron route deployed
- Migration audit: all 12 files present and applied, no gaps
- Regression: 1365 Vitest + 38 integration tests all pass
