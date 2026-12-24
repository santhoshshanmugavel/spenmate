#!/usr/bin/env bash
# Concurrency regression tests for reserve_commitment_occurrence.
#
# Needs REAL independent database sessions (committed fixtures, parallel psql
# processes), so this cannot be a rolled-back SQL file. Each scenario forces a
# deterministic interleaving with a "holder" session that keeps a row lock open
# while the sessions under test start, then releases it.
#
#   C1  status race: a skip commits between the function's lookup and its row lock.
#       Expect: reservation rejected (P0002), reserved_minor stays 0.
#   C2  same, but the occurrence became 'paid'.
#   C3  card-bill path (no reserve account): two concurrent reserves of 100000
#       must both land (200000), not overwrite each other (lost update).
#   C4  account path: two concurrent reserves on the same occurrence both land.
#   C5  account path: two DIFFERENT occurrences, each 600000, on a 1,000,000
#       account must not both succeed (serialization of the guard under the per-user reservation lock).
#   C7  the commitment's reserve account is changed while a call waits for the
#       account lock: the reservation is validated against the account the commitment
#       has when the write happens (affordable new account: lands; unaffordable: P0007,
#       nothing reserved) -- never against the stale old account.
#   C8  the commitment is soft-deleted while the call waits for the ROW lock
#       (the join side is not locked: needs the separate fresh-snapshot read).
#   C9  the reserve account is re-pointed while the call waits for the ROW lock (same rule as C7).
#   C6  stress: 6 parallel sessions x 10 reserves on two occurrences of one
#       account: no deadlock / serialization error, totals exact.
#
# Migrations under test: 20261222000011 .. 20261222000016 (the Prompt 5 behaviours are
# preserved by the guard trigger of 20261222000014).
# Local database only. Fixtures are committed and removed at the end.
#
# Usage (docker):
#   PSQL="docker exec -i supabase_db_spencare psql" \
#   DB_URL="postgresql://postgres:postgres@localhost/postgres" \
#   bash supabase/tests/reserve_commitment_occurrence_concurrency.sh

set -u

PSQL=${PSQL:-psql}
DB_URL=${DB_URL:-"postgresql://postgres:postgres@127.0.0.1:54322/postgres"}

PASS=0
FAIL=0
pass() { echo "PASS  $1"; PASS=$((PASS+1)); }
fail() { echo "FAIL  $1"; FAIL=$((FAIL+1)); }

U='c0ffee01-0000-0000-0000-000000000001'
BANK='c0ffee01-0000-0000-0000-0000000000a1'
CMT_ACC='c0ffee01-0000-0000-0000-0000000000c1'   # commitment with reserve account
CMT_CARD='c0ffee01-0000-0000-0000-0000000000c2'  # card-bill commitment (no reserve account)
OC1='c0ffee01-0000-0000-0000-0000000000e1'
OC2='c0ffee01-0000-0000-0000-0000000000e2'
OCARD='c0ffee01-0000-0000-0000-0000000000e3'
OC4='c0ffee01-0000-0000-0000-0000000000e4'
OC5A='c0ffee01-0000-0000-0000-0000000000e5'
OC5B='c0ffee01-0000-0000-0000-0000000000e6'
CMT5A='c0ffee01-0000-0000-0000-0000000000c5'
CMT5B='c0ffee01-0000-0000-0000-0000000000c6'
BANK2='c0ffee01-0000-0000-0000-0000000000a2'
CMT7='c0ffee01-0000-0000-0000-0000000000c7'
OC7='c0ffee01-0000-0000-0000-0000000000e7'

sql()  { $PSQL "$DB_URL" -qtAX -c "$1" 2>&1; }
# Run one statement as the authenticated user inside its own transaction.
as_user() {
  $PSQL "$DB_URL" -qtAX -c "begin; set local role authenticated;
    select set_config('request.jwt.claims','{\"sub\":\"$U\",\"role\":\"authenticated\"}',true);
    $1; commit;" 2>&1 | grep -v '^$' | grep -v '^SET$' | tail -n 3
}
reserve() { as_user "select (public.reserve_commitment_occurrence('$U','$1',$2))->>'reserved_minor'"; }
# Same as reserve() but keeps the whole server message (reserve() trims to the last 3 lines).
reserve_full() { $PSQL "$DB_URL" -qtAX -c "begin; set local role authenticated;
    select set_config('request.jwt.claims','{\"sub\":\"$U\",\"role\":\"authenticated\"}',true);
    select (public.reserve_commitment_occurrence('$U','$1',$2))->>'reserved_minor'; commit;" 2>&1; }
val()     { sql "select reserved_minor from public.planned_commitment_occurrences where id='$1'"; }

cleanup() {
  sql "begin;
    delete from public.planned_commitment_occurrences where user_id='$U';
    delete from public.planned_commitments where user_id='$U';
    delete from public.smart_save_pools where user_id='$U';
    delete from public.accounts where user_id='$U';
    delete from public.security_settings where user_id='$U';
    delete from public.profiles where user_id='$U';
    delete from auth.users where id='$U';
    commit;" >/dev/null
}
trap cleanup EXIT
cleanup

reset_fixture() {
  sql "begin;
    update public.planned_commitment_occurrences
       set reserved_minor = 0, status = 'upcoming', paid_at = null where user_id='$U';
    commit;" >/dev/null
}

echo "=== reserve_commitment_occurrence concurrency tests ==="

sql "begin;
  insert into auth.users (id, email, created_at, updated_at, role, aud)
    values ('$U','reserve-conc@spencare.test', now(), now(), 'authenticated','authenticated');
  insert into public.profiles (user_id, display_name, preferred_currency, created_at, updated_at)
    values ('$U','Conc Test','INR', now(), now()) on conflict (user_id) do nothing;
  insert into public.accounts (id, user_id, name, type, currency, balance_minor, is_archived, created_at, updated_at)
    values ('$BANK','$U','Conc Bank','bank','INR',1000000,false, now(), now());
  insert into public.accounts (id, user_id, name, type, currency, balance_minor, is_archived, created_at, updated_at)
    values ('$BANK2','$U','Conc Bank 2','bank','INR',1000000,false, now(), now());
  -- A pool row so the balance guard is live regardless of the missing-pool fix.
  insert into public.smart_save_pools (user_id, currency) values ('$U','INR');
  insert into public.planned_commitments (id, user_id, name, currency, amount_minor, payment_frequency, next_payment_date, reserve_account_id, status) values
    ('$CMT_ACC','$U','Conc Acc','INR',600000,'monthly', current_date+10,'$BANK','active'),
    ('$CMT_CARD','$U','Conc Card','INR',500000,'monthly', current_date+10,null,'active'),
    ('$CMT5A','$U','Conc 5A','INR',600000,'monthly', current_date+10,'$BANK','active'),
    ('$CMT5B','$U','Conc 5B','INR',600000,'monthly', current_date+10,'$BANK','active'),
    ('$CMT7','$U','Conc 7','INR',500000,'monthly', current_date+10,'$BANK','active');
  insert into public.planned_commitment_occurrences (id, commitment_id, user_id, due_date, amount_minor, reserved_minor, status) values
    ('$OC1','$CMT_ACC','$U', current_date+10, 500000, 0,'upcoming'),
    ('$OC2','$CMT_ACC','$U', current_date+11, 500000, 0,'upcoming'),
    ('$OCARD','$CMT_CARD','$U', current_date+10, 500000, 0,'upcoming'),
    ('$OC4','$CMT_ACC','$U', current_date+12, 500000, 0,'upcoming'),
    ('$OC5A','$CMT5A','$U', current_date+10, 600000, 0,'upcoming'),
    ('$OC5B','$CMT5B','$U', current_date+10, 600000, 0,'upcoming'),
    ('$OC7','$CMT7','$U', current_date+10, 500000, 0,'upcoming');
  commit;" | grep -i error && { echo "FIXTURE SETUP FAILED"; exit 2; }

# ---------------------------------------------------------------- C1 / C2
for STATUS in skipped paid; do
  reset_fixture
  # Holder: flips the status but keeps the transaction open for 4s.
  sql "begin; update public.planned_commitment_occurrences set status='$STATUS' where id='$OC1';
       select pg_sleep(4); commit;" >/dev/null &
  HOLD=$!
  sleep 1.5
  T0=$(date +%s)
  OUT=$(reserve "$OC1" 100000)   # lookup sees 'upcoming' (holder uncommitted), then waits on the row lock
  T1=$(date +%s)
  wait $HOLD
  GOT=$(val "$OC1")
  ST=$(sql "select status from public.planned_commitment_occurrences where id='$OC1'")
  # Guard against a vacuous pass: the call must have been BLOCKED behind the holder
  # (>= 1s) and rejected for the right reason, not merely have seen a finished status.
  if [ $((T1-T0)) -lt 1 ]; then fail "C1 ($STATUS): reserve was not blocked behind the holder (timing); interleaving not exercised"
  elif [ "$GOT" = "0" ] && [ "$ST" = "$STATUS" ] && echo "$OUT" | grep -q "not found or not in upcoming"; then pass "C1 status race ($STATUS): no reservation placed on ineligible occurrence"
  else fail "C1 status race ($STATUS): reserved_minor=$GOT status=$ST (reserve output: $OUT)"; fi
done

# ---------------------------------------------------------------- C3 card-bill lost update
reset_fixture
sql "begin; select 1 from public.planned_commitment_occurrences where id='$OCARD' for update;
     select pg_sleep(4); commit;" >/dev/null &
HOLD=$!
sleep 1.5
reserve "$OCARD" 100000 >/dev/null &
R1=$!
reserve "$OCARD" 100000 >/dev/null &
R2=$!
wait $HOLD $R1 $R2
GOT=$(val "$OCARD")
if [ "$GOT" = "200000" ]; then pass "C3 card-bill: two concurrent reserves both applied (200000)"
else fail "C3 card-bill: expected 200000, got $GOT (lost update)"; fi

# ---------------------------------------------------------------- C4 account path, same row
reset_fixture
sql "begin; select 1 from public.planned_commitment_occurrences where id='$OC4' for update;
     select pg_sleep(4); commit;" >/dev/null &
HOLD=$!
sleep 1.5
reserve "$OC4" 100000 >/dev/null &
R1=$!
reserve "$OC4" 100000 >/dev/null &
R2=$!
wait $HOLD $R1 $R2
GOT=$(val "$OC4")
if [ "$GOT" = "200000" ]; then pass "C4 account path: two concurrent reserves both applied (200000)"
else fail "C4 account path: expected 200000, got $GOT"; fi

# ---------------------------------------------------------------- C5 over-balance under concurrency
reset_fixture
reserve "$OC5A" 600000 >/dev/null &
R1=$!
reserve "$OC5B" 600000 >/dev/null &
R2=$!
wait $R1 $R2
A=$(val "$OC5A"); B=$(val "$OC5B")
TOTAL=$((A+B))
if [ "$TOTAL" -le 1000000 ] && [ "$TOTAL" -ge 600000 ]; then pass "C5 over-balance: concurrent reserves cannot exceed the 1,000,000 balance (total=$TOTAL)"
else fail "C5 over-balance: A=$A B=$B total=$TOTAL"; fi

# ---------------------------------------------------------------- C7 reserve account changes mid-call
for VARIANT in rich poor; do
  reset_fixture
  if [ "$VARIANT" = rich ]; then B2BAL=1000000; else B2BAL=50000; fi
  sql "update public.accounts set balance_minor=$B2BAL where id='$BANK2'; update public.planned_commitments set reserve_account_id='$BANK' where id='$CMT7'" >/dev/null
  # Holder owns the per-user reservation lock, then re-points the commitment and commits.
  sql "begin; select pg_advisory_xact_lock(hashtext('reservation'), hashtext('$U'));
       select pg_sleep(4);
       update public.planned_commitments set reserve_account_id='$BANK2' where id='$CMT7'; commit;" >/dev/null &
  HOLD=$!
  sleep 1.5
  T0=$(date +%s)
  OUT=$(reserve_full "$OC7" 100000)      # waits for the reservation lock, then sees the re-pointed account
  T1=$(date +%s)
  wait $HOLD
  GOT=$(val "$OC7")
  if [ $((T1-T0)) -lt 1 ]; then fail "C7 ($VARIANT) reserve was not blocked behind the holder (timing)"
  elif [ "$VARIANT" = rich ] && [ "$GOT" = "100000" ]; then pass "C7 account re-pointed mid-call: validated against the NEW (affordable) account and landed"
  elif [ "$VARIANT" = poor ] && [ "$GOT" = "0" ] && echo "$OUT" | grep -qi "exceed available balance"; then pass "C7 account re-pointed mid-call: validated against the NEW account (50,000): P0007, nothing reserved"
  else fail "C7 ($VARIANT) reserved_minor=$GOT output: $OUT"; fi
  sql "update public.accounts set balance_minor=1000000 where id='$BANK2'; update public.planned_commitments set reserve_account_id='$BANK' where id='$CMT7'" >/dev/null
done

# ---------------------------------------------------------------- C8 commitment soft-deleted during the ROW-lock wait
reset_fixture
sql "begin; select 1 from public.planned_commitment_occurrences where id='$OC7' for update;
     select pg_sleep(4);
     update public.planned_commitments set deleted_at = now() where id='$CMT7'; commit;" >/dev/null &
HOLD=$!
sleep 1.5
T0=$(date +%s); OUT=$(reserve "$OC7" 100000); T1=$(date +%s)
wait $HOLD
GOT=$(val "$OC7")
if [ $((T1-T0)) -lt 1 ]; then fail "C8 reserve was not blocked behind the holder (timing)"
elif [ "$GOT" = "0" ] && echo "$OUT" | grep -q "not found or not in upcoming"; then pass "C8 commitment soft-deleted during row-lock wait: rejected, nothing reserved"
else fail "C8 expected P0002 and 0 reserved, got reserved_minor=$GOT output: $OUT"; fi
sql "update public.planned_commitments set deleted_at = null where id='$CMT7'" >/dev/null

# ---------------------------------------------------------------- C9 reserve account re-pointed during the ROW-lock wait
for VARIANT in rich poor; do
  reset_fixture
  if [ "$VARIANT" = rich ]; then B2BAL=1000000; else B2BAL=50000; fi
  sql "update public.accounts set balance_minor=$B2BAL where id='$BANK2'" >/dev/null
  sql "begin; select 1 from public.planned_commitment_occurrences where id='$OC7' for update;
       select pg_sleep(4);
       update public.planned_commitments set reserve_account_id='$BANK2' where id='$CMT7'; commit;" >/dev/null &
  HOLD=$!
  sleep 1.5
  T0=$(date +%s); OUT=$(reserve_full "$OC7" 100000); T1=$(date +%s)
  wait $HOLD
  GOT=$(val "$OC7")
  if [ $((T1-T0)) -lt 1 ]; then fail "C9 ($VARIANT) reserve was not blocked behind the holder (timing)"
  elif [ "$VARIANT" = rich ] && [ "$GOT" = "100000" ]; then pass "C9 re-pointed during row-lock wait: validated against the NEW (affordable) account and landed"
  elif [ "$VARIANT" = poor ] && [ "$GOT" = "0" ] && echo "$OUT" | grep -qi "exceed available balance"; then pass "C9 re-pointed during row-lock wait: validated against the NEW account (50,000): P0007, nothing reserved"
  else fail "C9 ($VARIANT) reserved_minor=$GOT output: $OUT"; fi
  sql "update public.accounts set balance_minor=1000000 where id='$BANK2'; update public.planned_commitments set reserve_account_id='$BANK' where id='$CMT7'" >/dev/null
done

# ---------------------------------------------------------------- C6 stress / deadlock
reset_fixture
LOG=$(mktemp)
for i in 1 2 3 4 5 6; do
  (
    for j in 1 2 3 4 5 6 7 8 9 10; do
      reserve "$OC1" 1000 >>"$LOG" 2>&1
      reserve "$OC2" 1000 >>"$LOG" 2>&1
    done
  ) &
done
wait
A=$(val "$OC1"); B=$(val "$OC2")
if grep -qiE "deadlock|40P01|40001|could not serialize" "$LOG"; then fail "C6 stress: deadlock or serialization error observed"
elif [ "$A" = "60000" ] && [ "$B" = "60000" ]; then pass "C6 stress: no deadlock, exact totals (60000 + 60000)"
else fail "C6 stress: expected 60000/60000, got $A/$B (log: $(sort "$LOG" | uniq -c | head -3 | tr '\n' ';'))"; fi
rm -f "$LOG"

echo ""
echo "=== Results: PASS=$PASS FAIL=$FAIL ==="
[ "$FAIL" -eq 0 ]
