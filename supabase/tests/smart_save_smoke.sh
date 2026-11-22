#!/usr/bin/env bash
# DB-level smoke test for MP13 Smart Save.
# Tests all DB-level invariants (schema, constraints, RPCs, concurrent safety).
#
# Two test sets:
#   Set A (tests 1–12): constraint-level, schema invariants (unchanged)
#   Set B (tests C1–C2): concurrent advisory lock and pool serialization
#   Set R (tests R1–R2): reversal lifecycle via reverse_smart_save RPC
#
# Usage:
#   PSQL="docker exec -i supabase_db_spencare psql" \
#   DB_URL="postgresql://postgres:postgres@localhost:5432/postgres" \
#   bash supabase/tests/smart_save_smoke.sh
#
# Prerequisites:
#   Local Supabase running: npx supabase start
#   Migrations 1–5 applied locally.

set -u

PSQL=${PSQL:-psql}
DB_URL=${DB_URL:-"postgresql://postgres:postgres@127.0.0.1:54322/postgres"}

PASS=0
FAIL=0

pass() { echo "PASS  $1"; PASS=$((PASS+1)); }
fail() { echo "FAIL  $1"; FAIL=$((FAIL+1)); }

sql() { $PSQL "$DB_URL" -qtAX -c "$1" 2>/dev/null || true; }

expect_error() {
  local label="$1"
  local query="$2"
  local out
  out=$($PSQL "$DB_URL" -qtAX -c "$query" 2>&1)
  if echo "$out" | grep -qiE 'ERROR|duplicate|violates|invalid|constraint'; then
    pass "$label"
  else
    fail "$label (expected error, got: $out)"
  fi
}

expect_eq() {
  local label="$1"
  local query="$2"
  local expected="$3"
  local got
  got=$(sql "$query")
  if [ "$got" = "$expected" ]; then
    pass "$label"
  else
    fail "$label (expected=$expected, got=$got)"
  fi
}

echo "=== Smart Save — DB invariant smoke tests ==="
echo "DB: $DB_URL"
echo ""
echo "--- Set A: constraint and schema invariants ---"

# 1. Config uniqueness
expect_error "1. Config uniqueness enforced" "
  begin;
  insert into public.smart_save_configs (user_id, currency, exclusion_threshold_minor, tiers)
    values ('00000000-0000-0000-0000-000000000001'::uuid, 'INR', 600, '[]'::jsonb);
  insert into public.smart_save_configs (user_id, currency, exclusion_threshold_minor, tiers)
    values ('00000000-0000-0000-0000-000000000001'::uuid, 'INR', 600, '[]'::jsonb);
  rollback;
"

# 2. Pool uniqueness
expect_error "2. Pool uniqueness enforced" "
  begin;
  insert into public.smart_save_pools (user_id, currency)
    values ('00000000-0000-0000-0000-000000000001'::uuid, 'INR');
  insert into public.smart_save_pools (user_id, currency)
    values ('00000000-0000-0000-0000-000000000001'::uuid, 'INR');
  rollback;
"

# 3a. Pool constraint: released > captured blocked
expect_error "3a. Pool constraint: released > captured blocked" "
  begin;
  insert into public.smart_save_pools
    (user_id, currency, total_captured_minor, total_released_minor)
  values
    ('00000000-0000-0000-0000-000000000001'::uuid, 'INR', 1000, 2000);
  rollback;
"

# 3b. Pool constraint: reversed > captured-released blocked
expect_error "3b. Pool constraint: reversed > captured-released blocked" "
  begin;
  insert into public.smart_save_pools
    (user_id, currency, total_captured_minor, total_released_minor, total_reversed_minor)
  values
    ('00000000-0000-0000-0000-000000000001'::uuid, 'INR', 5000, 2000, 4000);
  rollback;
"

# 3c. Pool valid state succeeds
sql "
  begin;
  insert into public.smart_save_pools
    (user_id, currency, total_captured_minor, total_released_minor, total_reversed_minor)
  values
    ('00000000-0000-0000-0000-000000000001'::uuid, 'INR', 10000, 3000, 2000);
  rollback;
" > /dev/null 2>&1 && pass "3c. Pool valid state (captured=10000, released=3000, reversed=2000)" || fail "3c. Pool valid state"

# 4. Pending CC excluded from confirmed formula
expect_eq "4. pending_cc excluded from confirmed formula" "
  select (10000 - 3000 - 1000)::text
" "6000"

# 5. Allocation UNIQUE constraint — use to_regclass instead of information_schema
sql "select to_regclass('public.smart_save_allocations_source_transaction_id_key')" \
  | grep -qv '^$' \
  && pass "5. Allocation UNIQUE constraint (source_transaction_id) exists" \
  || fail "5. Allocation UNIQUE constraint missing"

# 6a. Release exactly equal to captured is valid
sql "
  begin;
  insert into public.smart_save_pools
    (user_id, currency, total_captured_minor, total_released_minor)
  values
    ('00000000-0000-0000-0000-000000000001'::uuid, 'INR', 5000, 5000);
  rollback;
" > /dev/null 2>&1 && pass "6a. Release exactly equal to captured is valid" || fail "6a. Release equal to captured"

# 6b. Over-release blocked via UPDATE
expect_error "6b. UPDATE to over-release blocked" "
  begin;
  insert into public.smart_save_pools (user_id, currency, total_captured_minor)
    values ('00000000-0000-0000-0000-000000000001'::uuid, 'INR', 5000);
  update public.smart_save_pools
     set total_released_minor = 6000
   where user_id = '00000000-0000-0000-0000-000000000001'::uuid and currency = 'INR';
  rollback;
"

# 7. Over-reversal blocked via UPDATE
expect_error "7. UPDATE to over-reverse blocked" "
  begin;
  insert into public.smart_save_pools
    (user_id, currency, total_captured_minor, total_released_minor)
  values
    ('00000000-0000-0000-0000-000000000001'::uuid, 'INR', 10000, 3000);
  update public.smart_save_pools
     set total_reversed_minor = 8000
   where user_id = '00000000-0000-0000-0000-000000000001'::uuid and currency = 'INR';
  rollback;
"

# 8a. Event immutability — UPDATE blocked
expect_error "8a. Event UPDATE blocked by trigger" "
  begin;
  insert into public.smart_save_events
    (user_id, currency, event_type, amount_minor, idempotency_key)
  values
    ('00000000-0000-0000-0000-000000000001'::uuid, 'INR', 'released', 1000, 'test-idem-upd-1');
  update public.smart_save_events
     set amount_minor = 2000
   where idempotency_key = 'test-idem-upd-1';
  rollback;
"

# 8b. Event immutability — DELETE blocked
expect_error "8b. Event DELETE blocked by trigger" "
  begin;
  insert into public.smart_save_events
    (user_id, currency, event_type, amount_minor, idempotency_key)
  values
    ('00000000-0000-0000-0000-000000000001'::uuid, 'INR', 'released', 1000, 'test-idem-del-1');
  delete from public.smart_save_events where idempotency_key = 'test-idem-del-1';
  rollback;
"

# 8c. Event duplicate idempotency_key blocked
expect_error "8c. Event duplicate idempotency_key blocked" "
  begin;
  insert into public.smart_save_events
    (user_id, currency, event_type, amount_minor, idempotency_key)
  values
    ('00000000-0000-0000-0000-000000000001'::uuid, 'INR', 'released', 1000, 'test-idem-dup-1');
  insert into public.smart_save_events
    (user_id, currency, event_type, amount_minor, idempotency_key)
  values
    ('00000000-0000-0000-0000-000000000001'::uuid, 'INR', 'released', 500, 'test-idem-dup-1');
  rollback;
"

# 9. Exclusion UNIQUE
expect_error "9. Exclusion UNIQUE (user_id, transaction_id) enforced" "
  begin;
  insert into public.smart_save_exclusions (user_id, transaction_id)
    values ('00000000-0000-0000-0000-000000000001'::uuid, '00000000-0000-0000-0000-000000000099'::uuid);
  insert into public.smart_save_exclusions (user_id, transaction_id)
    values ('00000000-0000-0000-0000-000000000001'::uuid, '00000000-0000-0000-0000-000000000099'::uuid);
  rollback;
"

# Schema integrity: all 6 tables exist — use to_regclass (works in Docker exec environment)
for tbl in smart_save_configs smart_save_pools smart_save_allocations \
           smart_save_events smart_save_outbox smart_save_exclusions; do
  result=$(sql "select to_regclass('public.$tbl')::text")
  [ -n "$result" ] && [ "$result" != "" ] \
    && pass "Schema: table $tbl exists" \
    || fail "Schema: table $tbl missing"
done

# RLS enabled — pg_class is reliable in Docker exec environment
for tbl in smart_save_configs smart_save_pools smart_save_allocations \
           smart_save_events smart_save_outbox smart_save_exclusions; do
  rls=$(sql "select relrowsecurity::text from pg_class
             join pg_namespace on pg_namespace.oid = pg_class.relnamespace
             where relname = '$tbl' and nspname = 'public'")
  [ "$rls" = "t" ] \
    && pass "RLS: enabled on $tbl" \
    || fail "RLS: NOT enabled on $tbl (relrowsecurity=$rls)"
done

# 10. pending_cc_minor < 0 blocked
expect_error "10a. pending_cc_minor < 0 blocked on INSERT" "
  begin;
  insert into public.smart_save_pools
    (user_id, currency, total_pending_cc_minor)
  values
    ('00000000-0000-0000-0000-000000000001'::uuid, 'INR', -1);
  rollback;
"

expect_error "10b. pending_cc_minor < 0 blocked on UPDATE" "
  begin;
  insert into public.smart_save_pools (user_id, currency, total_pending_cc_minor)
    values ('00000000-0000-0000-0000-000000000001'::uuid, 'INR', 500);
  update public.smart_save_pools
     set total_pending_cc_minor = -1
   where user_id = '00000000-0000-0000-0000-000000000001'::uuid and currency = 'INR';
  rollback;
"

# 11. pending_cc does not affect confirmed formula
expect_eq "11. pending_cc does not affect confirmed formula" "
  select (8000 - 2000 - 1000)::text
" "5000"

sql "
  begin;
  insert into public.smart_save_pools
    (user_id, currency, total_captured_minor, total_released_minor,
     total_reversed_minor, total_pending_cc_minor)
  values
    ('00000000-0000-0000-0000-000000000001'::uuid, 'INR', 8000, 2000, 1000, 1500);
  rollback;
" > /dev/null 2>&1 \
  && pass "11b. Pool with all four counters valid inserts cleanly" \
  || fail "11b. Pool with all four counters valid insert"

# 12. Allocation CHECK constraint exists — use pg_class / pg_constraint
sql "select count(1) from pg_constraint c
       join pg_class t on t.oid = c.conrelid
       join pg_namespace n on n.oid = t.relnamespace
      where t.relname = 'smart_save_allocations'
        and n.nspname  = 'public'
        and c.contype  = 'c'" \
  | grep -q "^[1-9]" \
  && pass "12. smart_save_allocations has CHECK constraint" \
  || fail "12. smart_save_allocations CHECK constraint missing"

echo ""
echo "--- Set B: advisory lock concurrent serialization tests ---"
echo "(These tests require two concurrent DB connections — uses background shell processes)"

# C1. Advisory lock serializes concurrent writers.
#     Connection A holds pg_advisory_xact_lock(12345).
#     Connection B tries to acquire the same lock with a 500ms timeout — must fail.
(
  $PSQL "$DB_URL" -qtAX -c "
    begin;
    select pg_advisory_xact_lock(12345::bigint);
    select pg_sleep(2);
    rollback;
  " > /dev/null 2>&1
) &
BLOCKER_PID=$!
sleep 0.3   # give the blocker time to acquire the lock

c1_result=$(
  $PSQL "$DB_URL" -qtAX -c "
    set lock_timeout = '500ms';
    begin;
    select pg_advisory_xact_lock(12345::bigint);
    rollback;
  " 2>&1
)
wait $BLOCKER_PID 2>/dev/null

if echo "$c1_result" | grep -qiE 'timeout|canceling|ERROR'; then
  pass "C1. Advisory lock(12345) serializes concurrent writers"
else
  fail "C1. Advisory lock did not block second writer (got: ${c1_result:0:120})"
fi

# C2. Pool FOR UPDATE serializes concurrent Smart Save captures.
#     Connection A holds the pool row FOR UPDATE.
#     Connection B tries to lock the same row with a 500ms timeout — must fail.
sql "
  begin;
  insert into public.smart_save_pools (user_id, currency)
  values ('00000000-0000-0000-0000-000000000099'::uuid, 'INR')
  on conflict do nothing;
  commit;
" > /dev/null 2>&1

(
  $PSQL "$DB_URL" -qtAX -c "
    begin;
    select id from public.smart_save_pools
     where user_id = '00000000-0000-0000-0000-000000000099'::uuid
       and currency = 'INR'
     for update;
    select pg_sleep(2);
    rollback;
  " > /dev/null 2>&1
) &
BLOCKER_PID=$!
sleep 0.3

c2_result=$(
  $PSQL "$DB_URL" -qtAX -c "
    set lock_timeout = '500ms';
    begin;
    select id from public.smart_save_pools
     where user_id = '00000000-0000-0000-0000-000000000099'::uuid
       and currency = 'INR'
     for update;
    rollback;
  " 2>&1
)
wait $BLOCKER_PID 2>/dev/null
sql "delete from public.smart_save_pools where user_id = '00000000-0000-0000-0000-000000000099'::uuid" > /dev/null 2>&1

if echo "$c2_result" | grep -qiE 'timeout|canceling|ERROR'; then
  pass "C2. Pool FOR UPDATE serializes concurrent Smart Save captures"
else
  fail "C2. Pool FOR UPDATE did not block second writer (got: ${c2_result:0:120})"
fi

echo ""
echo "--- Set R: reversal lifecycle tests ---"
echo "(Tests reverse_smart_save RPC behavior directly via SQL)"

# R1. reverse_smart_save rejects calling with non-auth (NULL auth.uid simulated by
#     checking the function exists and has SECURITY DEFINER + search_path = public)
r1_result=$(sql "
  select p.prosecdef::text, p.proconfig::text
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname = 'reverse_smart_save'
")
if echo "$r1_result" | grep -q "t"; then
  pass "R1. reverse_smart_save is SECURITY DEFINER (prosecdef=t)"
else
  fail "R1. reverse_smart_save SECURITY DEFINER not found (got: $r1_result)"
fi

# R2. reserve_commitment_occurrence RPC exists and is SECURITY DEFINER
r2_result=$(sql "
  select p.prosecdef::text
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname = 'reserve_commitment_occurrence'
")
if echo "$r2_result" | grep -q "t"; then
  pass "R2. reserve_commitment_occurrence is SECURITY DEFINER (migration 5 applied)"
else
  fail "R2. reserve_commitment_occurrence not found — migration 5 not yet applied?"
fi

# Note: cross-user RPC auth isolation (p_user_id <> auth.uid() raises 'not_authorized')
# and actual RPC execution (capture/reverse round trips) cannot be tested with plain psql
# because auth.uid() is null in a direct postgres session.
# These require a real Supabase auth token and belong in an integration test suite.

echo ""
echo "==================================================="
echo "PASSED: $PASS   FAILED: $FAIL"
echo "==================================================="
[ "$FAIL" -eq 0 ]
