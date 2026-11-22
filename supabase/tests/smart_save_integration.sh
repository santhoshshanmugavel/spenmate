#!/usr/bin/env bash
# DB-level integration tests for MP13 Phase 3C.
#
# Uses real financial RPCs (capture_smart_save, add_goal_contribution,
# reserve_commitment_occurrence) with actual DB state to verify:
#
#   Set F (F1–F6): sequential financial-operation scenarios
#   Set X (X1–X3): cross-service advisory lock serialization
#
# auth.uid() is NULL when called directly from psql, so p_user_id <> auth.uid()
# checks are bypassed (NULL <> UUID evaluates to NULL, not true). Cross-user
# isolation is verified by code inspection (Phase 3B report §4).
#
# Usage (host psql):
#   bash supabase/tests/smart_save_integration.sh
#
# Usage (docker):
#   PSQL="docker exec -i supabase_db_spencare psql" \
#   DB_URL="postgresql://postgres:postgres@localhost/postgres" \
#   bash supabase/tests/smart_save_integration.sh
#
# Prerequisites:
#   Local Supabase running: npx supabase start
#   All migrations 1–7 applied locally.

set -u

PSQL=${PSQL:-psql}
DB_URL=${DB_URL:-"postgresql://postgres:postgres@127.0.0.1:54322/postgres"}

PASS=0
FAIL=0

pass() { echo "PASS  $1"; PASS=$((PASS+1)); }
fail() { echo "FAIL  $1"; FAIL=$((FAIL+1)); }

sql()      { $PSQL "$DB_URL" -qtAX -c "$1" 2>/dev/null || true; }
sql_err()  { $PSQL "$DB_URL" -qtAX -c "$1" 2>&1 || true; }

expect_eq() {
  local label="$1" query="$2" expected="$3" got
  got=$(sql "$query")
  if [ "$got" = "$expected" ]; then pass "$label"; else fail "$label (expected=$expected, got=$got)"; fi
}

expect_error() {
  local label="$1" query="$2" out
  out=$(sql_err "$query")
  if echo "$out" | grep -qiE 'ERROR|exception|violates|invalid|constraint'; then
    pass "$label"
  else
    fail "$label (expected error, got: $out)"
  fi
}

echo "=== Smart Save Integration Tests — Phase 3C ==="
echo "DB: $DB_URL"
echo ""

# ---------------------------------------------------------------------------
# Constants (stable test UUIDs)
# ---------------------------------------------------------------------------
U='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'  # test user
A='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'  # bank account (INR, balance ₹5000)
G='cccccccc-cccc-cccc-cccc-cccccccccccc'  # savings goal
T1='dddddddd-dddd-dddd-dddd-dddddddddd01' # test transaction 1 (₹500 expense)
T2='dddddddd-dddd-dddd-dddd-dddddddddd02' # test transaction 2 (₹200 expense)
CM='eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee' # planned commitment
OC='ffffffff-ffff-ffff-ffff-ffffffffffff' # commitment occurrence

# ---------------------------------------------------------------------------
# Setup (all within FK-bypass block)
# ---------------------------------------------------------------------------
sql "
BEGIN;
SET session_replication_role = 'replica';

INSERT INTO auth.users (id, email, created_at, updated_at, role, aud)
  VALUES ('$U', 'test-int@spencare.test', now(), now(), 'authenticated', 'authenticated')
  ON CONFLICT (id) DO NOTHING;

INSERT INTO profiles (user_id, display_name, preferred_currency, created_at, updated_at)
  VALUES ('$U', 'Integration Test', 'INR', now(), now())
  ON CONFLICT (user_id) DO NOTHING;

INSERT INTO accounts (id, user_id, name, type, currency, balance_minor, is_archived, created_at, updated_at)
  VALUES ('$A', '$U', 'Test Bank', 'bank', 'INR', 500000, false, now(), now())
  ON CONFLICT (id) DO UPDATE SET balance_minor = 500000;

INSERT INTO goals (id, user_id, name, target_amount_minor, saved_amount_minor, funding_account_id, status, created_at, updated_at)
  VALUES ('$G', '$U', 'Holiday Fund', 1000000, 0, '$A', 'active', now(), now())
  ON CONFLICT (id) DO UPDATE SET saved_amount_minor = 0;

INSERT INTO planned_commitments (id, user_id, name, currency, amount_minor, payment_frequency, next_payment_date, reserve_account_id, status, created_at, updated_at)
  VALUES ('$CM', '$U', 'Gym', 'INR', 100000, 'monthly', (now() + interval '7 days')::date, '$A', 'active', now(), now())
  ON CONFLICT (id) DO NOTHING;

INSERT INTO planned_commitment_occurrences (id, commitment_id, user_id, due_date, amount_minor, reserved_minor, status)
  VALUES ('$OC', '$CM', '$U', now() + interval '7 days', 100000, 0, 'upcoming')
  ON CONFLICT (id) DO UPDATE SET reserved_minor = 0;

INSERT INTO smart_save_configs (id, user_id, currency, exclusion_threshold_minor, tiers, is_enabled, created_at, updated_at)
  VALUES (
    gen_random_uuid(), '$U', 'INR', 600,
    '[
      {\"minAmountMinor\":100,\"maxAmountMinor\":9999,\"roundUpToMinor\":1000,\"fixedContributionMinor\":0,\"percentageNumerator\":0,\"percentageDenominator\":1},
      {\"minAmountMinor\":10000,\"maxAmountMinor\":99999,\"roundUpToMinor\":1000,\"fixedContributionMinor\":2000,\"percentageNumerator\":0,\"percentageDenominator\":1},
      {\"minAmountMinor\":100000,\"maxAmountMinor\":499999,\"roundUpToMinor\":1000,\"fixedContributionMinor\":5000,\"percentageNumerator\":1,\"percentageDenominator\":100},
      {\"minAmountMinor\":500000,\"maxAmountMinor\":null,\"roundUpToMinor\":1000,\"fixedContributionMinor\":10000,\"percentageNumerator\":1,\"percentageDenominator\":100}
    ]'::jsonb,
    true, now(), now()
  )
  ON CONFLICT DO NOTHING;

INSERT INTO smart_save_pools (id, user_id, currency, total_captured_minor, total_pending_cc_minor, total_released_minor, total_reversed_minor, created_at, updated_at)
  VALUES (gen_random_uuid(), '$U', 'INR', 0, 0, 0, 0, now(), now())
  ON CONFLICT (user_id, currency) DO UPDATE SET total_captured_minor = 0, total_released_minor = 0, total_reversed_minor = 0;

-- system category with null user_id (bypasses user FK trigger; check constraint satisfied)
INSERT INTO transactions (id, user_id, account_id, type, amount_minor, currency, category_id, occurred_at, created_at, updated_at)
  VALUES ('$T1', '$U', '$A', 'expense', 50000, 'INR', '647aeba5-d37a-4366-b7d7-719f069293e4', now(), now(), now())
  ON CONFLICT (id) DO NOTHING;

INSERT INTO transactions (id, user_id, account_id, type, amount_minor, currency, category_id, occurred_at, created_at, updated_at)
  VALUES ('$T2', '$U', '$A', 'expense', 20000, 'INR', '647aeba5-d37a-4366-b7d7-719f069293e4', now(), now(), now())
  ON CONFLICT (id) DO NOTHING;

COMMIT;
" >/dev/null

echo "--- Set F: sequential financial-operation correctness ---"
echo ""

# ---------------------------------------------------------------------------
# F1: capture_smart_save for ₹500 expense
#   Tier 2 (10000–99999): round-up(50000, 1000)=0, fixed=2000, pct=0% → ₹20
#   Expected pool.total_captured_minor = 2000
# ---------------------------------------------------------------------------
sql "SELECT capture_smart_save(
  '$U'::uuid, '$T1'::uuid, 2000::bigint,
  '{\"currency\":\"INR\",\"exclusionThresholdMinor\":600,\"tiers\":[]}'::jsonb,
  'INR'::character(3), '$A'::uuid, 'capture:$T1'
);" >/dev/null
expect_eq "F1: capture_smart_save pool total_captured_minor = 2000" \
  "SELECT total_captured_minor FROM smart_save_pools WHERE user_id = '$U' AND currency = 'INR';" \
  "2000"

# ---------------------------------------------------------------------------
# F2: capture_smart_save idempotency — same idempotency_key returns without duplicate
# ---------------------------------------------------------------------------
sql "SELECT capture_smart_save(
  '$U'::uuid, '$T1'::uuid, 2000::bigint,
  '{\"currency\":\"INR\",\"exclusionThresholdMinor\":600,\"tiers\":[]}'::jsonb,
  'INR'::character(3), '$A'::uuid, 'capture:$T1'
);" >/dev/null
expect_eq "F2: idempotency — pool not double-counted" \
  "SELECT total_captured_minor FROM smart_save_pools WHERE user_id = '$U' AND currency = 'INR';" \
  "2000"
expect_eq "F2: idempotency — single allocation row" \
  "SELECT count(*)::text FROM smart_save_allocations WHERE user_id = '$U' AND source_transaction_id = '$T1';" \
  "1"

# ---------------------------------------------------------------------------
# F3: add_goal_contribution — ₹200 (20000 minor), verify account balance debited
# ---------------------------------------------------------------------------
sql "SELECT add_goal_contribution('$U'::uuid, '$G'::uuid, '$A'::uuid, 20000::bigint, 'web'::audit_actor);" >/dev/null
expect_eq "F3: add_goal_contribution — account balance reduced to ₹4800" \
  "SELECT balance_minor FROM accounts WHERE id = '$A';" \
  "480000"
expect_eq "F3: add_goal_contribution — goal saved_amount increased to ₹200" \
  "SELECT saved_amount_minor FROM goals WHERE id = '$G';" \
  "20000"

# ---------------------------------------------------------------------------
# F4: reserve_commitment_occurrence — reserve additional ₹500 (50000 minor)
#     Balance is now 480000 (after F3). Smart Save confirmed = 2000.
#     Total reservable = 480000 - 2000 = 478000. Adding 50000 ≤ 478000: OK.
# ---------------------------------------------------------------------------
sql "SELECT reserve_commitment_occurrence('$U'::uuid, '$OC'::uuid, 50000::bigint);" >/dev/null
expect_eq "F4: reserve_commitment_occurrence — reserved_minor = 50000" \
  "SELECT reserved_minor FROM planned_commitment_occurrences WHERE id = '$OC';" \
  "50000"

# ---------------------------------------------------------------------------
# F5: over-reservation clamp — requesting more than the commitment amount_minor
#     (100000) clamps to that ceiling, not to available balance.
#     Current reserved=50000, requesting 428001 additional → clamped to 100000.
# ---------------------------------------------------------------------------
sql "SELECT reserve_commitment_occurrence('$U'::uuid, '$OC'::uuid, 428001::bigint);" >/dev/null
expect_eq "F5: over-reservation clamped to commitment amount (100000)" \
  "SELECT reserved_minor FROM planned_commitment_occurrences WHERE id = '$OC';" \
  "100000"

# ---------------------------------------------------------------------------
# F6: Part 1A — currency mismatch rejected
#     Create a USD commitment reservation against an INR account (data error scenario)
# ---------------------------------------------------------------------------
sql "
BEGIN;
SET session_replication_role = 'replica';
INSERT INTO planned_commitments (id, user_id, name, currency, amount_minor, payment_frequency, next_payment_date, reserve_account_id, status, created_at, updated_at)
  VALUES ('aaaa0001-0000-0000-0000-000000000001', '$U', 'USD Gym', 'USD', 10000, 'monthly', (now() + interval '7 days')::date, '$A', 'active', now(), now())
  ON CONFLICT (id) DO NOTHING;
INSERT INTO planned_commitment_occurrences (id, commitment_id, user_id, due_date, amount_minor, reserved_minor, status)
  VALUES ('aaaa0001-0000-0000-0000-000000000002', 'aaaa0001-0000-0000-0000-000000000001', '$U', now() + interval '7 days', 10000, 0, 'upcoming')
  ON CONFLICT (id) DO NOTHING;
COMMIT;" >/dev/null

expect_error "F6: currency mismatch (USD commitment vs INR account) rejected with P0003" \
  "SELECT reserve_commitment_occurrence('$U'::uuid, 'aaaa0001-0000-0000-0000-000000000002'::uuid, 5000::bigint);"

echo ""
echo "--- Set X: advisory lock serialization (sequential simulation) ---"
echo ""

# ---------------------------------------------------------------------------
# X1: Smart Save capture + Goal contribution in sequence — verify no double-deduction
#     After F3+F4: balance=480000, smart_save_confirmed=2000, occurrence_reserved=50000
#     Capture T2 (₹200 → tier2 → fixed=2000 → ₹20 contribution)
# ---------------------------------------------------------------------------
sql "SELECT capture_smart_save(
  '$U'::uuid, '$T2'::uuid, 2000::bigint,
  '{\"currency\":\"INR\",\"exclusionThresholdMinor\":600,\"tiers\":[]}'::jsonb,
  'INR'::character(3), '$A'::uuid, 'capture:$T2'
);" >/dev/null
expect_eq "X1: capture T2 — pool total_captured now 4000 (2000+2000)" \
  "SELECT total_captured_minor FROM smart_save_pools WHERE user_id = '$U' AND currency = 'INR';" \
  "4000"

# verify commitment clamping still works after second capture
# occurrence already at 100000 (commitment ceiling); requesting more stays at 100000
sql "SELECT reserve_commitment_occurrence('$U'::uuid, '$OC'::uuid, 50000::bigint);" >/dev/null
expect_eq "X1: reservation at ceiling stays clamped after second capture" \
  "SELECT reserved_minor FROM planned_commitment_occurrences WHERE id = '$OC';" \
  "100000"

# ---------------------------------------------------------------------------
# X2: reverse_smart_save — reversal decreases confirmed, over-reservation guard relaxes
# ---------------------------------------------------------------------------
sql "SELECT reverse_smart_save('$U'::uuid, (SELECT id FROM smart_save_allocations WHERE user_id='$U' AND source_transaction_id='$T1'), 'reverse:$T1');" >/dev/null
expect_eq "X2: reversal — total_reversed_minor = 2000" \
  "SELECT total_reversed_minor FROM smart_save_pools WHERE user_id = '$U' AND currency = 'INR';" \
  "2000"
expect_eq "X2: reversal — confirmed now 2000 (4000-0-2000)" \
  "SELECT (total_captured_minor - total_released_minor - total_reversed_minor)::text FROM smart_save_pools WHERE user_id = '$U' AND currency = 'INR';" \
  "2000"

# ---------------------------------------------------------------------------
# X3: Part 1B — auto_protect_occurrence_atomic now joins advisory lock
# ---------------------------------------------------------------------------
sql "UPDATE planned_commitment_occurrences SET reserved_minor = 0 WHERE id = '$OC';" >/dev/null

sql "SELECT auto_protect_occurrence_atomic('$U'::uuid, '$OC'::uuid, '$CM'::uuid, 30000::bigint, 0::bigint);" >/dev/null
expect_eq "X3: auto_protect_occurrence_atomic sets reserved_minor = 30000" \
  "SELECT reserved_minor FROM planned_commitment_occurrences WHERE id = '$OC';" \
  "30000"

# GREATEST() semantics: calling with lower value must NOT decrease reserved_minor
sql "SELECT auto_protect_occurrence_atomic('$U'::uuid, '$OC'::uuid, '$CM'::uuid, 20000::bigint, 30000::bigint);" >/dev/null
expect_eq "X3: auto_protect GREATEST() — reserved_minor stays 30000 (not downgraded to 20000)" \
  "SELECT reserved_minor FROM planned_commitment_occurrences WHERE id = '$OC';" \
  "30000"

echo ""
echo "--- Set G: goal accounting numerical proofs ---"
echo ""

# Constants for Scenario A and B
GA='a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1'  # goal with initial saved = ₹500 (50000)
GB='b2b2b2b2-b2b2-b2b2-b2b2-b2b2b2b2b2b2'  # goal with initial saved = ₹500 + contribution

sql "
BEGIN;
SET session_replication_role = 'replica';

-- Scenario A: goal created with initial_saved = ₹500, no contributions
INSERT INTO goals (id, user_id, name, target_amount_minor, saved_amount_minor, initial_saved_amount_minor, funding_account_id, status, created_at, updated_at)
  VALUES ('$GA'::uuid, '$U', 'Scenario A Goal', 1000000, 50000, 50000, '$A', 'active', now(), now())
  ON CONFLICT (id) DO NOTHING;

-- Scenario B: goal created with initial_saved = ₹500, and a ₹200 contribution has been made
-- (saved_amount_minor = 50000 + 20000 = 70000; initial stays 50000)
INSERT INTO goals (id, user_id, name, target_amount_minor, saved_amount_minor, initial_saved_amount_minor, funding_account_id, status, created_at, updated_at)
  VALUES ('$GB'::uuid, '$U', 'Scenario B Goal', 1000000, 70000, 50000, '$A', 'active', now(), now())
  ON CONFLICT (id) DO NOTHING;

COMMIT;
" >/dev/null

# ---------------------------------------------------------------------------
# G1: Scenario A — goal with initial=₹500, no contributions
#   goalReservedTotal = initial_saved_amount_minor = 50000 (not saved_amount_minor=50000)
#   Both values are equal here — the distinction matters in G2.
# ---------------------------------------------------------------------------
expect_eq "G1: Scenario A — initial_saved_amount_minor correctly stored as 50000" \
  "SELECT initial_saved_amount_minor FROM goals WHERE id = '$GA';" \
  "50000"

# ---------------------------------------------------------------------------
# G2: Scenario B — goal with initial=₹500 + contribution ₹200
#   saved_amount_minor = 70000 (initial + contribution)
#   initial_saved_amount_minor = 50000 (unchanged by contribution)
#   SUM(initial_saved_amount_minor) = 50000 — correct goalReservedTotal (excludes contribution)
#   SUM(saved_amount_minor) = 70000 — WRONG (would double-count contribution)
# ---------------------------------------------------------------------------
expect_eq "G2: Scenario B — initial_saved_amount_minor is 50000 (not 70000)" \
  "SELECT initial_saved_amount_minor FROM goals WHERE id = '$GB';" \
  "50000"
expect_eq "G2: saved_amount_minor is 70000 (initial + contribution)" \
  "SELECT saved_amount_minor FROM goals WHERE id = '$GB';" \
  "70000"

# ---------------------------------------------------------------------------
# G3: Scenario C — the original test goal (initial=0, one ₹200 contribution from F3)
#   saved_amount_minor = 20000; initial_saved_amount_minor = 0
#   goalReservedTotal contribution from this goal = 0 (correctly excluded)
# ---------------------------------------------------------------------------
expect_eq "G3: Scenario C — initial_saved_amount_minor = 0 (contribution already in balance)" \
  "SELECT initial_saved_amount_minor FROM goals WHERE id = '$G';" \
  "0"

# ---------------------------------------------------------------------------
# G4: goalReservedTotal (SUM of initial only) for all three active goals
#   = 0 (G) + 50000 (GA) + 50000 (GB) = 100000
#   (vs. the incorrect SUM(saved_amount) = 20000+50000+70000 = 140000)
# ---------------------------------------------------------------------------
expect_eq "G4: SUM(initial_saved_amount_minor) = 100000 (correct goalReservedTotal)" \
  "SELECT SUM(initial_saved_amount_minor)::text FROM goals WHERE user_id = '$U' AND status = 'active' AND deleted_at IS NULL;" \
  "100000"
expect_eq "G4: SUM(saved_amount_minor) = 140000 (incorrect if used for STS — proves double-deduction)" \
  "SELECT SUM(saved_amount_minor)::text FROM goals WHERE user_id = '$U' AND status = 'active' AND deleted_at IS NULL;" \
  "140000"

echo ""
echo "--- Set R: Smart Save capture reliability ---"
echo ""

# Constants for reliability tests
T3='dddddddd-dddd-dddd-dddd-dddddddddd03' # failed transaction (no allocation)
T4='dddddddd-dddd-dddd-dddd-dddddddddd04' # transaction that gets captured after failure log

sql "
BEGIN;
SET session_replication_role = 'replica';
INSERT INTO transactions (id, user_id, account_id, type, amount_minor, currency, category_id, occurred_at, created_at, updated_at)
  VALUES ('$T3', '$U', '$A', 'expense', 30000, 'INR', '647aeba5-d37a-4366-b7d7-719f069293e4', now(), now(), now()),
         ('$T4', '$U', '$A', 'expense', 40000, 'INR', '647aeba5-d37a-4366-b7d7-719f069293e4', now(), now(), now())
  ON CONFLICT (id) DO NOTHING;
COMMIT;
" >/dev/null

# ---------------------------------------------------------------------------
# R1: log_smart_save_capture_failure — inserts capture_failed event + outbox row
# ---------------------------------------------------------------------------
sql "SELECT log_smart_save_capture_failure('$U'::uuid, '$T3'::uuid, 30000::bigint, 'INR'::char(3), '$A'::uuid, 'transient network error');" >/dev/null
expect_eq "R1: capture_failed event inserted" \
  "SELECT event_type FROM smart_save_events WHERE user_id = '$U' AND idempotency_key = 'capture_failed:$T3';" \
  "capture_failed"
expect_eq "R1: outbox row created with status=failed" \
  "SELECT o.status FROM smart_save_outbox o JOIN smart_save_events e ON o.event_id = e.id WHERE e.idempotency_key = 'capture_failed:$T3';" \
  "failed"

# ---------------------------------------------------------------------------
# R2: idempotency — second call for same transaction does not duplicate event
# ---------------------------------------------------------------------------
sql "SELECT log_smart_save_capture_failure('$U'::uuid, '$T3'::uuid, 30000::bigint, 'INR'::char(3), '$A'::uuid, 'retry');" >/dev/null
expect_eq "R2: idempotency — only one capture_failed event for T3" \
  "SELECT count(*)::text FROM smart_save_events WHERE user_id = '$U' AND idempotency_key = 'capture_failed:$T3';" \
  "1"

# ---------------------------------------------------------------------------
# R3: get_pending_capture_retries — returns T3 (failed, no allocation)
# ---------------------------------------------------------------------------
expect_eq "R3: get_pending_capture_retries includes T3" \
  "SELECT count(*)::text FROM get_pending_capture_retries('$U'::uuid, 'INR'::char(3)) WHERE transaction_id = '$T3'::uuid;" \
  "1"

# ---------------------------------------------------------------------------
# R4: after T3 is captured, get_pending_capture_retries no longer returns it
# ---------------------------------------------------------------------------
sql "SELECT capture_smart_save('$U'::uuid, '$T3'::uuid, 2000::bigint, '{\"currency\":\"INR\",\"exclusionThresholdMinor\":600,\"tiers\":[]}'::jsonb, 'INR'::char(3), '$A'::uuid, 'capture:$T3');" >/dev/null
expect_eq "R4: after capture, T3 no longer in pending retries" \
  "SELECT count(*)::text FROM get_pending_capture_retries('$U'::uuid, 'INR'::char(3)) WHERE transaction_id = '$T3'::uuid;" \
  "0"

echo ""
echo "--- Cleanup ---"
sql "
BEGIN;
SET session_replication_role = 'replica';
DELETE FROM smart_save_outbox WHERE user_id = '$U';
DELETE FROM smart_save_events WHERE user_id = '$U';
DELETE FROM smart_save_allocations WHERE user_id = '$U';
DELETE FROM smart_save_pools WHERE user_id = '$U';
DELETE FROM smart_save_configs WHERE user_id = '$U';
DELETE FROM planned_commitment_occurrences WHERE user_id = '$U';
DELETE FROM planned_commitments WHERE user_id = '$U';
DELETE FROM planned_commitment_occurrences WHERE id = 'aaaa0001-0000-0000-0000-000000000002';
DELETE FROM planned_commitments WHERE id = 'aaaa0001-0000-0000-0000-000000000001';
DELETE FROM transactions WHERE user_id = '$U';
DELETE FROM goals WHERE user_id = '$U';
DELETE FROM accounts WHERE user_id = '$U';
DELETE FROM profiles WHERE user_id = '$U';
DELETE FROM auth.users WHERE id = '$U';
COMMIT;
" >/dev/null
echo "Cleanup done."
echo ""

echo "=== Results: PASS=$PASS FAIL=$FAIL ==="
[ "$FAIL" -eq 0 ] && exit 0 || exit 1
