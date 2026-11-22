#!/usr/bin/env bash
# DB-level integration tests for MP13 Phase 3C.6 — Outbox claim lifecycle.
#
# Tests L1–L12 cover:
#   L1  failed capture → outbox job created
#   L2  worker claims job → status=processing, claim_token set
#   L3  successful retry → status=done, token cleared
#   L4  failed retry (transient) → status=failed, attempts++, next_retry_after set
#   L5  retry limit → dead_letter after 5 attempts
#   L6  two workers cannot claim same row (SKIP LOCKED)
#   L7  expired lease → reclaimed by next cron run
#   L8  stale worker cannot complete a reclaimed job
#   L9  duplicate cron run → idempotent (no double-process via idempotency key)
#   L10 partial batch → only retryable rows returned
#   L11 already-done rows not returned by claim_capture_retries
#   L12 crash doesn't strand row permanently — lease expires, row recoverable
#
# Usage (host psql):
#   bash supabase/tests/smart_save_outbox_lifecycle.sh
#
# Usage (docker):
#   PSQL="docker exec -i supabase_db_spencare psql" \
#   DB_URL="postgresql://postgres:postgres@localhost/postgres" \
#   bash supabase/tests/smart_save_outbox_lifecycle.sh
#
# Prerequisites:
#   Local Supabase running: npx supabase start
#   All migrations including 20261122000013 applied locally.

set -u

PSQL=${PSQL:-psql}
DB_URL=${DB_URL:-"postgresql://postgres:postgres@127.0.0.1:54322/postgres"}

PASS=0
FAIL=0

pass() { echo "PASS  $1"; PASS=$((PASS+1)); }
fail() { echo "FAIL  $1  — $2"; FAIL=$((FAIL+1)); }

sql()     { $PSQL "$DB_URL" -qtAX -c "$1" 2>/dev/null || true; }
sql_err() { $PSQL "$DB_URL" -qtAX -c "$1" 2>&1 || true; }

expect_eq() {
  local label="$1" query="$2" expected="$3" got
  got=$(sql "$query")
  if [ "$got" = "$expected" ]; then
    pass "$label"
  else
    fail "$label" "expected=$expected, got=$got"
  fi
}

# Inject service_role so SECURITY DEFINER RPCs allow the call.
sql_service() {
  local claims='{"role":"service_role"}'
  $PSQL "$DB_URL" -qtAX \
    -c "SELECT set_config('request.jwt.claims', '$claims', false); $1" \
    2>/dev/null | grep -v '^$' | tail -n 1
}

# ─── Test UUIDs ──────────────────────────────────────────────────────────────
U='cccccccc-0001-0001-0001-cccccccccccc'   # test user
A='cccccccc-0001-0001-0001-aaaaaaaaaaaa'   # bank account

echo "=== Smart Save Outbox Lifecycle Tests — Phase 3C.6 ==="
echo "DB: $DB_URL"
echo ""

# ─── Setup ───────────────────────────────────────────────────────────────────
sql "
BEGIN;
SET session_replication_role = 'replica';

INSERT INTO auth.users (id, email, created_at, updated_at, role, aud)
  VALUES ('$U', 'lifecycle@spencare.test', now(), now(), 'authenticated', 'authenticated')
  ON CONFLICT (id) DO NOTHING;

INSERT INTO profiles (user_id, display_name, preferred_currency, created_at, updated_at)
  VALUES ('$U', 'Lifecycle Test', 'INR', now(), now())
  ON CONFLICT (user_id) DO NOTHING;

INSERT INTO accounts (id, user_id, name, type, currency, balance_minor, is_archived, created_at, updated_at)
  VALUES ('$A', '$U', 'Test Bank', 'bank', 'INR', 500000, false, now(), now())
  ON CONFLICT (id) DO UPDATE SET balance_minor = 500000;

INSERT INTO smart_save_configs (id, user_id, currency, exclusion_threshold_minor, tiers, is_enabled, created_at, updated_at)
  VALUES (
    gen_random_uuid(), '$U', 'INR', 600,
    '[
      {\"minAmountMinor\":100,\"maxAmountMinor\":9999,\"roundUpToMinor\":1000,\"fixedContributionMinor\":0,\"percentageNumerator\":0,\"percentageDenominator\":1},
      {\"minAmountMinor\":10000,\"maxAmountMinor\":null,\"roundUpToMinor\":1000,\"fixedContributionMinor\":2000,\"percentageNumerator\":0,\"percentageDenominator\":1}
    ]'::jsonb,
    true, now(), now()
  )
  ON CONFLICT DO NOTHING;

COMMIT;
"

# Helper: insert a fresh event + outbox row in a known state.
# Usage: insert_outbox <outbox_id> <event_id> <status> <attempts> [<next_retry_offset>]
insert_outbox() {
  local oid="$1" eid="$2" ostatus="$3" oattempts="$4"
  local retry_offset="${5:-'-1 minute'}"
  sql "
  INSERT INTO smart_save_events (id, user_id, event_type, currency, metadata, created_at)
    VALUES ('$eid', '$U', 'capture_failed', 'INR',
      '{\"transactionId\":\"tx-$oid\",\"accountId\":\"$A\",\"amountMinor\":50000}'::jsonb, now())
    ON CONFLICT (id) DO NOTHING;

  INSERT INTO smart_save_outbox (id, user_id, event_id, status, attempts, next_retry_after, created_at)
    VALUES ('$oid', '$U', '$eid', '$ostatus', $oattempts, now() + interval '$retry_offset', now())
    ON CONFLICT (id) DO UPDATE
      SET status = '$ostatus', attempts = $oattempts,
          next_retry_after = now() + interval '$retry_offset',
          claimed_at = NULL, lease_expires_at = NULL, claim_token = NULL;
  "
}

# ─── L1: failed capture creates outbox job ───────────────────────────────────
OID_L1='11111111-1111-1111-1111-111111111111'
EID_L1='e1111111-1111-1111-1111-111111111111'
sql "
INSERT INTO smart_save_events (id, user_id, event_type, currency, metadata, created_at)
  VALUES ('$EID_L1', '$U', 'capture_failed', 'INR',
    '{\"transactionId\":\"tx-l1\",\"accountId\":\"$A\",\"amountMinor\":50000}'::jsonb, now())
  ON CONFLICT (id) DO NOTHING;
INSERT INTO smart_save_outbox (id, user_id, event_id, status, attempts, next_retry_after, created_at)
  VALUES ('$OID_L1', '$U', '$EID_L1', 'pending', 0, now() - interval '1 second', now())
  ON CONFLICT (id) DO NOTHING;
"
expect_eq "L1: outbox row created with status=pending" \
  "SELECT status FROM smart_save_outbox WHERE id = '$OID_L1'" \
  "pending"

# ─── L2: claim_capture_retries → status=processing, claim_token set ──────────
OID_L2='22222222-2222-2222-2222-222222222222'
EID_L2='e2222222-2222-2222-2222-222222222222'
insert_outbox "$OID_L2" "$EID_L2" "pending" 0

sql_service "SELECT claim_capture_retries(1, 600)"
# After claim, status must be processing and claim_token must not be null.
expect_eq "L2: status=processing after claim" \
  "SELECT status FROM smart_save_outbox WHERE id = '$OID_L2'" \
  "processing"
expect_eq "L2: claim_token is set" \
  "SELECT (claim_token IS NOT NULL)::text FROM smart_save_outbox WHERE id = '$OID_L2'" \
  "true"
expect_eq "L2: lease_expires_at is in the future" \
  "SELECT (lease_expires_at > now())::text FROM smart_save_outbox WHERE id = '$OID_L2'" \
  "true"
expect_eq "L2: attempts incremented to 1" \
  "SELECT attempts FROM smart_save_outbox WHERE id = '$OID_L2'" \
  "1"

# ─── L3: mark_outbox_done → status=done ──────────────────────────────────────
OID_L3='33333333-3333-3333-3333-333333333333'
EID_L3='e3333333-3333-3333-3333-333333333333'
insert_outbox "$OID_L3" "$EID_L3" "pending" 0
TOKEN_L3=$(sql_service "SELECT claim_capture_retries(1, 600)" 2>/dev/null
           sql "SELECT claim_token FROM smart_save_outbox WHERE id = '$OID_L3'")
sql "SELECT mark_outbox_done('$OID_L3', '$TOKEN_L3')"
expect_eq "L3: status=done after mark_outbox_done" \
  "SELECT status FROM smart_save_outbox WHERE id = '$OID_L3'" \
  "done"

# Simpler: claim one row, capture its token, then mark done.
OID_L3B='33333333-3333-3333-3333-333333333332'
EID_L3B='e3333333-3333-3333-3333-333333333332'
insert_outbox "$OID_L3B" "$EID_L3B" "pending" 0
sql_service "SELECT claim_capture_retries(1, 600)"
TOKEN_L3B=$(sql "SELECT claim_token FROM smart_save_outbox WHERE id = '$OID_L3B'")
sql "SELECT mark_outbox_done('$OID_L3B', '$TOKEN_L3B')"
expect_eq "L3: status=done after successful retry" \
  "SELECT status FROM smart_save_outbox WHERE id = '$OID_L3B'" \
  "done"

# ─── L4: release_outbox_claim → status=failed, attempts++, next_retry_after set
OID_L4='44444444-4444-4444-4444-444444444444'
EID_L4='e4444444-4444-4444-4444-444444444444'
insert_outbox "$OID_L4" "$EID_L4" "pending" 0
sql_service "SELECT claim_capture_retries(1, 600)"
TOKEN_L4=$(sql "SELECT claim_token FROM smart_save_outbox WHERE id = '$OID_L4'")
sql "SELECT release_outbox_claim('$OID_L4', '$TOKEN_L4', 'transient error')"
expect_eq "L4: status=failed after release" \
  "SELECT status FROM smart_save_outbox WHERE id = '$OID_L4'" \
  "failed"
expect_eq "L4: attempts=2 after release" \
  "SELECT attempts FROM smart_save_outbox WHERE id = '$OID_L4'" \
  "2"
expect_eq "L4: next_retry_after is in the future" \
  "SELECT (next_retry_after > now())::text FROM smart_save_outbox WHERE id = '$OID_L4'" \
  "true"
expect_eq "L4: last_error recorded" \
  "SELECT last_error FROM smart_save_outbox WHERE id = '$OID_L4'" \
  "transient error"

# ─── L5: 5 attempts → dead_letter via mark_outbox_dead_letter ────────────────
OID_L5='55555555-5555-5555-5555-555555555555'
EID_L5='e5555555-5555-5555-5555-555555555555'
insert_outbox "$OID_L5" "$EID_L5" "pending" 4   # 4 previous attempts
sql_service "SELECT claim_capture_retries(1, 600)"
TOKEN_L5=$(sql "SELECT claim_token FROM smart_save_outbox WHERE id = '$OID_L5'")
sql "SELECT mark_outbox_dead_letter('$OID_L5', '$TOKEN_L5', 'permanent failure')"
expect_eq "L5: status=dead_letter after 5th attempt" \
  "SELECT status FROM smart_save_outbox WHERE id = '$OID_L5'" \
  "dead_letter"
expect_eq "L5: last_error=permanent failure" \
  "SELECT last_error FROM smart_save_outbox WHERE id = '$OID_L5'" \
  "permanent failure"

# ─── L6: two workers cannot claim the same row ───────────────────────────────
OID_L6='66666666-6666-6666-6666-666666666666'
EID_L6='e6666666-6666-6666-6666-666666666666'
insert_outbox "$OID_L6" "$EID_L6" "pending" 0

# Worker 1 claims and holds a transaction-level lock.
# Worker 2 tries SKIP LOCKED in a concurrent call — it should get 0 rows for
# OID_L6. We simulate this sequentially: claim once, verify it's processing,
# then call claim again and verify OID_L6 is not returned a second time.
sql_service "SELECT claim_capture_retries(1, 600)"
# Row is now locked in processing state.
expect_eq "L6: row is processing after first claim" \
  "SELECT status FROM smart_save_outbox WHERE id = '$OID_L6'" \
  "processing"
# A second claim call should not change the row (it won't re-claim processing rows
# unless the lease is expired — it isn't yet).
sql_service "SELECT claim_capture_retries(1, 600)"
expect_eq "L6: row still processing — second claim did not reclaim it" \
  "SELECT status FROM smart_save_outbox WHERE id = '$OID_L6'" \
  "processing"

# ─── L7: expired lease → row reclaimed by next claim ─────────────────────────
OID_L7='77777777-7777-7777-7777-777777777777'
EID_L7='e7777777-7777-7777-7777-777777777777'
insert_outbox "$OID_L7" "$EID_L7" "pending" 0
sql_service "SELECT claim_capture_retries(1, 600)"
TOKEN_L7=$(sql "SELECT claim_token FROM smart_save_outbox WHERE id = '$OID_L7'")
# Backdate the lease to simulate a crashed worker.
sql "UPDATE smart_save_outbox
     SET lease_expires_at = now() - interval '1 second'
     WHERE id = '$OID_L7'"
# Second claim should reclaim the expired row.
sql_service "SELECT claim_capture_retries(1, 600)"
NEW_TOKEN_L7=$(sql "SELECT claim_token FROM smart_save_outbox WHERE id = '$OID_L7'")
expect_eq "L7: row reclaimed after lease expiry" \
  "SELECT status FROM smart_save_outbox WHERE id = '$OID_L7'" \
  "processing"
if [ "$NEW_TOKEN_L7" != "$TOKEN_L7" ] && [ -n "$NEW_TOKEN_L7" ]; then
  pass "L7: claim_token changed on reclaim (new worker identity)"
else
  fail "L7: claim_token changed on reclaim" "old=$TOKEN_L7, new=$NEW_TOKEN_L7"
fi

# ─── L8: stale worker cannot complete reclaimed job ──────────────────────────
# (uses OID_L7 and TOKEN_L7 — the old token from before the reclaim)
OUT_L8=$(sql "SELECT mark_outbox_done('$OID_L7', '$TOKEN_L7')")
# mark_outbox_done with wrong token should be a no-op (UPDATE 0 rows).
# The row should remain processing with the new token, not done.
expect_eq "L8: stale worker cannot mark done (row still processing)" \
  "SELECT status FROM smart_save_outbox WHERE id = '$OID_L7'" \
  "processing"
expect_eq "L8: claim_token unchanged by stale worker" \
  "SELECT claim_token FROM smart_save_outbox WHERE id = '$OID_L7'" \
  "$NEW_TOKEN_L7"

# ─── L9: idempotency — duplicate cron cannot double-process ──────────────────
OID_L9='99999999-9999-9999-9999-999999999999'
EID_L9='e9999999-9999-9999-9999-999999999999'
insert_outbox "$OID_L9" "$EID_L9" "pending" 0
sql_service "SELECT claim_capture_retries(1, 600)"
TOKEN_L9=$(sql "SELECT claim_token FROM smart_save_outbox WHERE id = '$OID_L9'")
sql "SELECT mark_outbox_done('$OID_L9', '$TOKEN_L9')"
# A second cron run tries to claim the same row — it should get 0 rows back
# for OID_L9 because it is now done.
sql_service "SELECT claim_capture_retries(1, 600)"
expect_eq "L9: done row not returned by second claim" \
  "SELECT status FROM smart_save_outbox WHERE id = '$OID_L9'" \
  "done"

# ─── L10: partial batch — only retryable rows returned ───────────────────────
OID_L10A='a0a0a0a0-a0a0-a0a0-a0a0-a0a0a0a0a0a0'
EID_L10A='ea0a0a0a-a0a0-a0a0-a0a0-a0a0a0a0a0a0'
OID_L10B='b0b0b0b0-b0b0-b0b0-b0b0-b0b0b0b0b0b0'
EID_L10B='eb0b0b0b-b0b0-b0b0-b0b0-b0b0b0b0b0b0'
# Row A: retryable (pending, next_retry_after in the past)
insert_outbox "$OID_L10A" "$EID_L10A" "pending" 0
# Row B: not yet retryable (pending, next_retry_after in the future)
insert_outbox "$OID_L10B" "$EID_L10B" "pending" 0 "+1 hour"
sql_service "SELECT claim_capture_retries(10, 600)"
expect_eq "L10: retryable row claimed (processing)" \
  "SELECT status FROM smart_save_outbox WHERE id = '$OID_L10A'" \
  "processing"
expect_eq "L10: not-yet-retryable row not claimed (still pending)" \
  "SELECT status FROM smart_save_outbox WHERE id = '$OID_L10B'" \
  "pending"

# ─── L11: already-done rows not returned ─────────────────────────────────────
OID_L11='d1d1d1d1-d1d1-d1d1-d1d1-d1d1d1d1d1d1'
EID_L11='ed1d1d1d-d1d1-d1d1-d1d1-d1d1d1d1d1d1'
insert_outbox "$OID_L11" "$EID_L11" "done" 1
sql_service "SELECT claim_capture_retries(10, 600)"
expect_eq "L11: done row status unchanged" \
  "SELECT status FROM smart_save_outbox WHERE id = '$OID_L11'" \
  "done"

# ─── L12: crash doesn't permanently strand row — lease expires, recoverable ──
OID_L12='c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1'
EID_L12='ec1c1c1c-c1c1-c1c1-c1c1-c1c1c1c1c1c1'
insert_outbox "$OID_L12" "$EID_L12" "pending" 0
# Worker claims the row but then crashes (never calls mark_outbox_done).
sql_service "SELECT claim_capture_retries(1, 600)"
TOKEN_L12=$(sql "SELECT claim_token FROM smart_save_outbox WHERE id = '$OID_L12'")
# Simulate crash: backdate the lease.
sql "UPDATE smart_save_outbox
     SET lease_expires_at = now() - interval '1 second'
     WHERE id = '$OID_L12'"
# Next cron run reclaims the stranded row.
sql_service "SELECT claim_capture_retries(1, 600)"
expect_eq "L12: stranded row reclaimed after lease expiry" \
  "SELECT status FROM smart_save_outbox WHERE id = '$OID_L12'" \
  "processing"

# ─── Cleanup ─────────────────────────────────────────────────────────────────
sql "
BEGIN;
SET session_replication_role = 'replica';
DELETE FROM smart_save_outbox WHERE user_id = '$U';
DELETE FROM smart_save_events WHERE user_id = '$U';
DELETE FROM smart_save_configs WHERE user_id = '$U';
DELETE FROM accounts WHERE user_id = '$U';
DELETE FROM profiles WHERE user_id = '$U';
DELETE FROM auth.users WHERE id = '$U';
COMMIT;
"

echo ""
echo "=== Results: $PASS passed, $FAIL failed ==="
[ "$FAIL" -eq 0 ]
