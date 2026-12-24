#!/usr/bin/env bash
# Multi-session regression tests for the reservation integrity boundary
# (migrations 20261222000011 .. 20261222000016; see reserve_commitment_occurrence_concurrency.sh
# for the Prompt 5 scenarios C1-C9, which also run against this chain).
#
# Real independent psql sessions on committed fixtures. A "holder" session pins a lock
# so the sessions under test queue up in a known order, then releases it. These are NOT
# sequential tests: every scenario has two or more transactions open at the same time.
#
#   P1  REPEATABLE READ / SERIALIZABLE sessions cannot bypass the cross-occurrence guard:
#       two sessions, snapshots taken before either writes, each reserve 600,000 on a
#       1,000,000 account. Without the isolation check both land (1,200,000).
#   P2  concurrent unprotects serialize on the row lock: 100,000 - 30,000 - 50,000 = 20,000
#       exactly (the old client read-modify-write loses one of them; shown as a control).
#   P3  reserve RPC vs auto_protect (service_role) vs confirm_command reserveOccurrence,
#       all queued behind the same account: exactly one of three fits.
#   P4  mixed stress, 6 writers for ~15 s (reserve, auto_protect, confirm_command,
#       unprotect, commitment re-point, soft-delete/un-delete): no deadlock, no
#       unexpected error, and the sum of live reservations never exceeds the balance.
#   P5  concurrent debit vs reserve: the reservation does not wait for (or lock) the
#       debit, the debit is not lost, and a debit that committed first is respected.
#   P6  pay_commitment_occurrence_atomic vs reserve on the SAME occurrence: no deadlock
#       and a consistent end state (paid exactly once, account debited once).
#   P8  re-point of a card-bill commitment (no account yet) vs an in-flight reserve: the re-point
#       waits, counts the reservation and is refused.
#   P9  account-key-first caller (goal / refund / Smart Save order) x pay order x reserve RPC: no deadlock.
#   P12 re-point changing payment+funding accounts too: no deadlock (second review N1).
#   P13 reserve racing a held re-point validates the NEW account.  P14 no advisory lock survives COMMIT.
#   P10 re-point FK wait on the new account x pay-order x reserve: no deadlock (independent review finding B1).
#   P11 commitment re-point under REPEATABLE READ refused.
#   P7  forced lock cycle: a session that takes the ACCOUNT row first and the occurrence row
#       second (pay's order) against the real reserve RPC. A guard that locked the account
#       row would deadlock here; the leaf-key design must not.
#
# Local database only; fixtures are committed and removed at the end.
#   PSQL="docker exec -i supabase_db_spencare psql" \
#   DB_URL="postgresql://postgres:postgres@localhost/postgres" \
#   bash supabase/tests/reservation_boundary_concurrency.sh

set -u
PSQL=${PSQL:-psql}
DB_URL=${DB_URL:-"postgresql://postgres:postgres@127.0.0.1:54322/postgres"}
TMP=$(mktemp -d)

PASS=0; FAIL=0
pass() { echo "PASS  $1"; PASS=$((PASS+1)); }
fail() { echo "FAIL  $1"; FAIL=$((FAIL+1)); }

U='c0ffee06-0000-0000-0000-000000000001'
BANK='c0ffee06-0000-0000-0000-0000000000a1'
BANK2='c0ffee06-0000-0000-0000-0000000000a2'
BANK3='c0ffee06-0000-0000-0000-0000000000a3'   # payment account for P6 (no reservations)
CAT='c0ffee06-0000-0000-0000-0000000000ca'
CA='c0ffee06-0000-0000-0000-0000000000c1'; OA='c0ffee06-0000-0000-0000-0000000000e1'
CB='c0ffee06-0000-0000-0000-0000000000c2'; OB='c0ffee06-0000-0000-0000-0000000000e2'
CC='c0ffee06-0000-0000-0000-0000000000c3'; OC='c0ffee06-0000-0000-0000-0000000000e3'
CP='c0ffee06-0000-0000-0000-0000000000c4'; OP='c0ffee06-0000-0000-0000-0000000000e4'
CN='c0ffee06-0000-0000-0000-0000000000c5'; ON_='c0ffee06-0000-0000-0000-0000000000e5'   # card-bill commitment (no reserve account)

sql() { $PSQL "$DB_URL" -qtAX -c "$1" 2>&1; }
CLAIMS="select set_config('request.jwt.claims','{\"sub\":\"$U\",\"role\":\"authenticated\"}',true)"
# as_user / as_service print the whole server output (no trimming).
as_user()    { $PSQL "$DB_URL" -qtAX -c "begin; set local role authenticated; $CLAIMS; $1; commit;" 2>&1; }
as_service() { $PSQL "$DB_URL" -qtAX -c "begin; set local role service_role; select set_config('request.jwt.claims','{\"role\":\"service_role\"}',true); $1; commit;" 2>&1; }
reserve()    { as_user "select (public.reserve_commitment_occurrence('$U','$1',$2))->>'reserved_minor'"; }
unprotect()  { as_user "select (public.unprotect_commitment_occurrence('$U','$1',$2))->>'reserved_minor'"; }
autoprot()   { as_service "select public.auto_protect_occurrence_atomic('$U','$1','$2',$3,0)::text"; }
confirm_reserve() {   # $1 occurrence, $2 additional
  local id; id=$(sql "insert into public.pending_confirmations (user_id, source, command_type, payload, preview, expires_at)
    values ('$U','mcp','reserveOccurrence','{\"occurrenceId\":\"$1\",\"additionalMinor\":$2}'::jsonb,'{}'::jsonb, now()+interval '1 hour') returning id" | head -1)
  as_user "select public.confirm_command('$U','$id','mcp')"
}
val()   { sql "select reserved_minor from public.planned_commitment_occurrences where id='$1'"; }
total() { sql "select coalesce(sum(o.reserved_minor),0) from public.planned_commitment_occurrences o join public.planned_commitments c on c.id=o.commitment_id
                where o.user_id='$U' and o.status='upcoming' and c.deleted_at is null and c.reserve_account_id='$1'"; }

cleanup() {
  sql "begin;
    delete from public.pending_confirmations where user_id='$U';
    delete from public.planned_commitment_occurrences where user_id='$U';
    delete from public.transactions where user_id='$U';
    delete from public.audit_log where user_id='$U';
    delete from public.planned_commitments where user_id='$U';
    delete from public.smart_save_pools where user_id='$U';
    delete from public.categories where user_id='$U';
    delete from public.accounts where user_id='$U';
    delete from public.security_settings where user_id='$U';
    delete from public.profiles where user_id='$U';
    delete from auth.users where id='$U';
    commit;" >/dev/null
  rm -rf "$TMP"
}
trap cleanup EXIT
cleanup; TMP=$(mktemp -d)

reset_fixture() {
  sql "begin;
    update public.planned_commitment_occurrences set reserved_minor=0, status='upcoming', paid_at=null, matched_transaction_id=null where user_id='$U';
    update public.planned_commitments set deleted_at=null, reserve_account_id='$BANK' where id in ('$CA','$CB','$CC');
    update public.planned_commitments set reserve_account_id=null where id='$CN';
    update public.planned_commitments set payment_account_id=null, funding_account_id=null where id in ('$CA','$CB','$CC');
    update public.accounts set balance_minor=1000000 where id in ('$BANK','$BANK2');
    update public.accounts set balance_minor=1000000 where id='$BANK3';
    delete from public.transactions where user_id='$U';
    commit;" >/dev/null
}

echo "=== reservation boundary concurrency tests ==="
sql "begin;
  insert into auth.users (id, email, created_at, updated_at, role, aud)
    values ('$U','boundary-conc@spencare.test', now(), now(), 'authenticated','authenticated');
  insert into public.profiles (user_id, display_name, preferred_currency, created_at, updated_at)
    values ('$U','Boundary Conc','INR', now(), now()) on conflict (user_id) do nothing;
  insert into public.categories (id, user_id, name) values ('$CAT','$U','Conc cat');
  insert into public.accounts (id, user_id, name, type, currency, balance_minor, is_archived, created_at, updated_at) values
    ('$BANK','$U','Bank','bank','INR',1000000,false, now(), now()),
    ('$BANK2','$U','Bank 2','bank','INR',1000000,false, now(), now()),
    ('$BANK3','$U','Bank 3 (payments)','bank','INR',1000000,false, now(), now());
  insert into public.planned_commitments (id, user_id, name, currency, amount_minor, payment_frequency, next_payment_date, reserve_account_id, payment_account_id, status) values
    ('$CA','$U','A','INR',600000,'monthly', current_date+10,'$BANK',null,'active'),
    ('$CB','$U','B','INR',600000,'monthly', current_date+10,'$BANK',null,'active'),
    ('$CC','$U','C','INR',500000,'monthly', current_date+10,'$BANK',null,'active'),
    ('$CP','$U','P','INR',100000,'monthly', current_date+10,'$BANK','$BANK3','active'),
    ('$CN','$U','N card-bill','INR',900000,'monthly', current_date+10,null,null,'active');
  insert into public.planned_commitment_occurrences (id, commitment_id, user_id, due_date, amount_minor, reserved_minor, status) values
    ('$OA','$CA','$U', current_date+10, 600000, 0,'upcoming'),
    ('$OB','$CB','$U', current_date+10, 600000, 0,'upcoming'),
    ('$OC','$CC','$U', current_date+10, 500000, 0,'upcoming'),
    ('$OP','$CP','$U', current_date+10, 100000, 0,'upcoming'),
    ('$ON_','$CN','$U', current_date+10, 900000, 0,'upcoming');
  commit;" | grep -i error && { echo "FIXTURE SETUP FAILED"; exit 2; }

# ------------------------------------------------------------------ P1 isolation
for ISO in "repeatable read" "serializable"; do
  reset_fixture
  for W in "$OA" "$OB"; do
    ( $PSQL "$DB_URL" -qtAX -c "begin isolation level $ISO; select count(*) from public.accounts;
        select pg_sleep(2); set local role authenticated; $CLAIMS;
        select (public.reserve_commitment_occurrence('$U','$W',600000))->>'reserved_minor'; commit;" > "$TMP/p1.$W" 2>&1 ) &
  done
  wait
  TOT=$(total "$BANK")
  if [ "$TOT" = "0" ] && grep -q "READ COMMITTED" "$TMP/p1.$OA" && grep -q "READ COMMITTED" "$TMP/p1.$OB"; then
    pass "P1 $ISO sessions: reservation increase refused (needs READ COMMITTED), nothing reserved"
  else fail "P1 $ISO: total reserved=$TOT (expected 0 and a READ COMMITTED refusal) A=[$(head -c 120 "$TMP/p1.$OA")]"; fi
done

# ------------------------------------------------------------------ P2 unprotect
reset_fixture
sql "update public.planned_commitment_occurrences set reserved_minor=100000 where id='$OA'" >/dev/null
# Control: the OLD client pattern (read, compute, write) loses an update. Run as the table owner because
# migration 16 rightly forbids it for API roles; this documents why the unprotect RPC exists.
for AMT in 30000 50000; do
  ( $PSQL "$DB_URL" -qtAX -c "do \$\$ declare v bigint; begin
      select reserved_minor into v from public.planned_commitment_occurrences where id='$OA'; perform pg_sleep(1.5);
      update public.planned_commitment_occurrences set reserved_minor = greatest(0, v - $AMT) where id='$OA'; end \$\$;" >/dev/null 2>&1 ) &
done
wait
CTRL=$(val "$OA")
if [ "$CTRL" != "20000" ]; then pass "P2-control old read-modify-write loses an update (final $CTRL, correct would be 20000)"
else fail "P2-control expected a lost update from the old pattern, got the correct 20000 (control not racing)"; fi
sql "update public.planned_commitment_occurrences set reserved_minor=100000 where id='$OA'" >/dev/null
sql "begin; select 1 from public.planned_commitment_occurrences where id='$OA' for update; select pg_sleep(3); commit;" >/dev/null &
HOLD=$!; sleep 1
( unprotect "$OA" 30000 > "$TMP/p2.a" ) & ( unprotect "$OA" 50000 > "$TMP/p2.b" ) &
wait
GOT=$(val "$OA"); AUD=$(sql "select count(*) from public.audit_log where user_id='$U' and action='unprotect_occurrence' and entity_id='$OA'")
if [ "$GOT" = "20000" ] && [ "$AUD" = "2" ]; then pass "P2 concurrent unprotects: exactly 100000-30000-50000 = 20000, two audit rows"
else fail "P2 reserved=$GOT audit=$AUD a=[$(cat "$TMP/p2.a")] b=[$(cat "$TMP/p2.b")]"; fi

# ------------------------------------------------------------------ P3 three writers, one account
reset_fixture
sql "begin; select pg_advisory_xact_lock(hashtext('reservation'), hashtext('$U')); select pg_sleep(4); commit;" >/dev/null &   # in-flight guard holder (the per-user reservation key)
HOLD=$!; sleep 1
( reserve "$OA" 600000 > "$TMP/p3.a" ) & ( autoprot "$OB" "$CB" 600000 > "$TMP/p3.b" ) & ( confirm_reserve "$OC" 500000 > "$TMP/p3.c" ) &
wait
TOT=$(total "$BANK"); NZ=$(sql "select count(*) from public.planned_commitment_occurrences where user_id='$U' and reserved_minor>0")
if [ "$NZ" = "1" ] && { [ "$TOT" = "600000" ] || [ "$TOT" = "500000" ]; } && ! grep -qi "deadlock" "$TMP"/p3.*; then
  pass "P3 reserve RPC / auto_protect / confirm_command racing for one account: exactly one fits (total=$TOT), no deadlock"
else fail "P3 total=$TOT nonzero_rows=$NZ a=[$(head -c 100 "$TMP/p3.a")] b=[$(head -c 100 "$TMP/p3.b")] c=[$(head -c 100 "$TMP/p3.c")]"; fi

# ------------------------------------------------------------------ P4 mixed stress
reset_fixture
sql "update public.accounts set balance_minor=1000000 where id in ('$BANK','$BANK2')" >/dev/null
N=12
w1() { for i in $(seq 1 $N); do reserve "$OA" 40000; reserve "$OB" 40000; done; }
w2() { for i in $(seq 1 $N); do autoprot "$OB" "$CB" $((i*50000)); autoprot "$OA" "$CA" $((i*30000)); done; }
w3() { for i in $(seq 1 $N); do confirm_reserve "$OC" 30000; done; }
w4() { for i in $(seq 1 $N); do unprotect "$OA" 25000; unprotect "$OB" 25000; unprotect "$OC" 20000; done; }
w5() { for i in $(seq 1 $N); do
         if [ $((i%2)) = 0 ]; then T="$BANK2"; else T="$BANK"; fi
         as_user "update public.planned_commitments set reserve_account_id='$T' where id='$CB'"; done; }
w6() { for i in $(seq 1 $N); do
         as_user "update public.planned_commitments set deleted_at=now() where id='$CC'"
         as_user "update public.planned_commitments set deleted_at=null where id='$CC'"; done; }
for W in w1 w2 w3 w4 w5 w6; do ( $W > "$TMP/p4.$W" 2>&1 ) & done
wait
BAD=$(cat "$TMP"/p4.w* | grep -E "ERROR|error" | grep -viE "exceed available balance|not found or not in upcoming|changed concurrently|record_not_found|reserved_check" | head -3)
DL=$(cat "$TMP"/p4.w* | grep -ci "deadlock")
T1=$(total "$BANK"); T2=$(total "$BANK2")
if [ "$DL" = "0" ] && [ -z "$BAD" ] && [ "$T1" -le 1000000 ] && [ "$T2" -le 1000000 ]; then
  pass "P4 mixed stress (6 writers x $N rounds): no deadlock, no unexpected error, live reservations BANK=$T1 BANK2=$T2 <= 1,000,000"
else fail "P4 deadlocks=$DL totals=$T1/$T2 unexpected=[$BAD]"; fi

# ------------------------------------------------------------------ P5 debit vs reserve
reset_fixture
debit() { as_user "select public.create_transaction('$U','$BANK','expense',500000,'$CAT', now(), 'conc debit')"; }
# 5a: the debit is in flight (account row locked, uncommitted) while the reservation runs.
( $PSQL "$DB_URL" -qtAX -c "begin; set local role authenticated; $CLAIMS;
    select public.create_transaction('$U','$BANK','expense',500000,'$CAT', now(), 'conc debit'); select pg_sleep(4); commit;" > "$TMP/p5.debit" 2>&1 ) &
HOLD=$!; sleep 1.5
T0=$(date +%s); OUT=$(reserve "$OA" 600000); T1=$(date +%s)
wait $HOLD
BAL=$(sql "select balance_minor from public.accounts where id='$BANK'"); RES=$(val "$OA")
if [ $((T1-T0)) -le 2 ] && [ "$RES" = "600000" ] && [ "$BAL" = "500000" ]; then
  pass "P5a reserve did not wait for the in-flight debit (serial order: reserve, then debit); debit not lost (balance 500000)"
else fail "P5a waited=$((T1-T0))s reserved=$RES balance=$BAL out=[$OUT] debit=[$(head -c 120 "$TMP/p5.debit")]"; fi
OUT=$(reserve "$OB" 1)
if echo "$OUT" | grep -qi "exceed available balance"; then pass "P5b after the debit committed the account is over-reserved: further increases are refused"
else fail "P5b expected refusal, got [$OUT]"; fi
reset_fixture
debit >/dev/null
OUT=$(reserve "$OA" 600000)
if echo "$OUT" | grep -qi "exceed available balance" && [ "$(val "$OA")" = "0" ]; then pass "P5c debit committed first (balance 500000): a 600000 reservation is refused"
else fail "P5c out=[$OUT] reserved=$(val "$OA")"; fi

# ------------------------------------------------------------------ P6 pay vs reserve, same occurrence
reset_fixture
sql "begin; select 1 from public.planned_commitment_occurrences where id='$OP' for update; select pg_sleep(3); commit;" >/dev/null &
HOLD=$!; sleep 1
( as_user "select public.pay_commitment_occurrence_atomic('$U','$OP','$CP','$BANK3','$CAT',100000,'pay P', current_date, null)" > "$TMP/p6.pay" ) &
( reserve "$OP" 100000 > "$TMP/p6.res" ) &
wait
ST=$(sql "select status from public.planned_commitment_occurrences where id='$OP'")
NT=$(sql "select count(*) from public.transactions where user_id='$U'"); BAL3=$(sql "select balance_minor from public.accounts where id='$BANK3'")
if [ "$ST" = "paid" ] && [ "$NT" = "1" ] && [ "$BAL3" = "900000" ] && ! grep -qi "deadlock" "$TMP"/p6.*; then
  pass "P6 pay vs reserve on one occurrence: paid exactly once, debited once (900000), no deadlock"
else fail "P6 status=$ST transactions=$NT balance3=$BAL3 pay=[$(head -c 100 "$TMP/p6.pay")] res=[$(head -c 100 "$TMP/p6.res")]"; fi

# ------------------------------------------------------------------ P7 forced lock cycle: pay-order vs reserve-order
# pay_commitment_occurrence_atomic locks account row -> occurrence row (via create_transaction, then the
# occurrence). A guard that locked the account row after the occurrence row would deadlock against it.
# Session X replays pay's order explicitly; session R runs the real reserve RPC in the gap.
reset_fixture
( $PSQL "$DB_URL" -qtAX -c "begin; select 1 from public.accounts where id='$BANK' for update; select pg_sleep(2.5);
    select 1 from public.planned_commitment_occurrences where id='$OA' for update; commit;" > "$TMP/p7.x" 2>&1 ) &
sleep 0.7
( reserve "$OA" 100000 > "$TMP/p7.r" 2>&1 ) &
wait
RES=$(val "$OA")
if [ "$RES" = "100000" ] && ! grep -qi "deadlock" "$TMP/p7.x" "$TMP/p7.r"; then
  pass "P7 pay-order (account row -> occurrence row) vs reserve: no deadlock, reservation landed (the guard never takes the account row)"
else fail "P7 reserved=$RES x=[$(head -c 160 "$TMP/p7.x")] r=[$(head -c 160 "$TMP/p7.r")]"; fi

# ------------------------------------------------------------------ P8 NULL -> account re-point vs in-flight reserve
# Review finding F2: a reserve on a card-bill commitment (no account yet) used to take no lock, so a concurrent
# re-point onto a poor account counted nothing and both committed (900000 reserved on a 100000 account).
reset_fixture
sql "update public.accounts set balance_minor=100000 where id='$BANK2'" >/dev/null
( $PSQL "$DB_URL" -qtAX -c "begin; set local role authenticated; $CLAIMS;
    select public.reserve_commitment_occurrence('$U','$ON_',900000); select pg_sleep(3); commit;" > "$TMP/p8.res" 2>&1 ) &
sleep 1
OUT=$(as_user "update public.planned_commitments set reserve_account_id='$BANK2' where id='$CN'")
wait
ACC=$(sql "select coalesce(reserve_account_id::text,'null') from public.planned_commitments where id='$CN'")
if echo "$OUT" | grep -qi "exceed available balance" && [ "$ACC" = "null" ] && [ "$(val "$ON_")" = "900000" ]; then
  pass "P8 re-point of a card-bill commitment waited for the in-flight reserve, counted it, and was refused (P0007); nothing re-pointed"
else fail "P8 account=$ACC reserved=$(val "$ON_") out=[$OUT]"; fi
sql "update public.accounts set balance_minor=1000000 where id='$BANK2'" >/dev/null

# ------------------------------------------------------------------ P9 advisory-first caller (goal/refund/smart-save order) x pay x reserve
# Review finding F1: with an account-keyed guard lock this is a three-session cycle
# (guard waits G's key, G waits the account row held by pay, pay waits the occurrence row held by the reserve).
reset_fixture
( $PSQL "$DB_URL" -qtAX -c "begin; select pg_advisory_xact_lock(hashtext('$BANK')); select pg_sleep(2.5);
    select 1 from public.accounts where id='$BANK' for update; commit;" > "$TMP/p9.g" 2>&1 ) &          # goal-like: account key -> account row
sleep 0.3
( $PSQL "$DB_URL" -qtAX -c "begin; select 1 from public.accounts where id='$BANK' for update; select pg_sleep(1.5);
    select 1 from public.planned_commitment_occurrences where id='$OA' for update; commit;" > "$TMP/p9.p" 2>&1 ) &   # pay-like: account row -> occurrence row
sleep 0.3
( $PSQL "$DB_URL" -qtAX -c "begin; set local role authenticated; $CLAIMS;
    select public.reserve_commitment_occurrence('$U','$OA',100000); select pg_sleep(3); commit;" > "$TMP/p9.r" 2>&1 ) &   # the real reserve RPC, txn held open
wait
if [ "$(val "$OA")" = "100000" ] && ! grep -qi "deadlock" "$TMP"/p9.*; then
  pass "P9 account-key-first caller x pay-order x reserve RPC: no deadlock, reservation landed"
else fail "P9 reserved=$(val "$OA") g=[$(head -c 140 "$TMP/p9.g")] p=[$(head -c 140 "$TMP/p9.p")] r=[$(head -c 140 "$TMP/p9.r")]"; fi

# ------------------------------------------------------------------ P10 re-point FK wait x pay-order x reserve (independent review, finding B1)
# The re-point trigger used to take the reservation key BEFORE the FK check's KEY SHARE on the NEW account. Pay-order
# (account row FOR UPDATE -> occurrence row) then closes a cycle: re-point holds the key and waits for the account,
# the reserve RPC holds the occurrence row and waits for the key, pay holds the account and waits for the occurrence.
reset_fixture
( $PSQL "$DB_URL" -qtAX -c "begin; select 1 from public.accounts where id='$BANK2' for update; select pg_sleep(3);
    select 1 from public.planned_commitment_occurrences where id='$OB' for update; commit;" > "$TMP/p10.p" 2>&1 ) &   # pay-like
sleep 0.7
( as_user "update public.planned_commitments set reserve_account_id='$BANK2' where id='$CA'" > "$TMP/p10.rp" 2>&1 ) &   # re-point onto the locked account
sleep 0.7
( reserve "$OB" 1000 > "$TMP/p10.r" 2>&1 ) &                                                                            # reserve on the occurrence pay wants
wait
ACC=$(sql "select reserve_account_id from public.planned_commitments where id='$CA'")
if [ "$(val "$OB")" = "1000" ] && [ "$ACC" = "$BANK2" ] && ! grep -qi "deadlock" "$TMP"/p10.*; then
  pass "P10 re-point (FK wait on the new account) x pay-order x reserve: no deadlock, reserve landed, re-point applied"
else fail "P10 reserved=$(val "$OB") account=$ACC :: $(cat "$TMP"/p10.* | tr "\n" " " | head -c 600)"; fi

# ------------------------------------------------------------------ P11 re-point guard needs READ COMMITTED (QA finding 3)
reset_fixture
OUT=$($PSQL "$DB_URL" -qtAX -c "begin isolation level repeatable read; select count(*) from public.accounts; set local role authenticated; $CLAIMS;
  update public.planned_commitments set reserve_account_id='$BANK2' where id='$CA'; commit;" 2>&1)
ACC=$(sql "select reserve_account_id from public.planned_commitments where id='$CA'")
if echo "$OUT" | grep -qi "READ COMMITTED" && [ "$ACC" = "$BANK" ]; then pass "P11 commitment re-point under REPEATABLE READ refused (needs READ COMMITTED), nothing re-pointed"
else fail "P11 account=$ACC out=[$(echo "$OUT" | head -c 200)]"; fi

# ------------------------------------------------------------------ P12 re-point changing PAYMENT/FUNDING accounts too (second review, N1)
# A re-point UPDATE can change reserve, payment and funding accounts in one statement; the FK checks on all three run after the
# BEFORE trigger, so all changed account rows must be locked before the key. Pay-like session holds the NEW payment account.
reset_fixture
( $PSQL "$DB_URL" -qtAX -c "begin; select 1 from public.accounts where id='$BANK3' for update; select pg_sleep(3);
    select 1 from public.planned_commitment_occurrences where id='$OB' for update; commit;" > "$TMP/p12.p" 2>&1 ) &
sleep 0.7
( as_user "update public.planned_commitments set reserve_account_id='$BANK2', payment_account_id='$BANK3', funding_account_id='$BANK3' where id='$CA'" > "$TMP/p12.rp" 2>&1 ) &
sleep 0.7
( reserve "$OB" 1000 > "$TMP/p12.r" 2>&1 ) &
wait
ACC=$(sql "select reserve_account_id from public.planned_commitments where id='$CA'")
if [ "$(val "$OB")" = "1000" ] && [ "$ACC" = "$BANK2" ] && ! grep -qi "deadlock" "$TMP"/p12.*; then
  pass "P12 re-point that also changes payment+funding accounts x pay-order x reserve: no deadlock, reserve landed, re-point applied"
else fail "P12 reserved=$(val "$OB") account=$ACC :: $(cat "$TMP"/p12.* | tr "\n" " " | head -c 600)"; fi

# ------------------------------------------------------------------ P13 reserve arriving while a re-point holds the key validates the NEW account
# (the commitment must be read AFTER the key is acquired)
reset_fixture
sql "update public.accounts set balance_minor=100000 where id='$BANK2'" >/dev/null
( $PSQL "$DB_URL" -qtAX -c "begin; set local role authenticated; $CLAIMS;
    update public.planned_commitments set reserve_account_id='$BANK2' where id='$CB'; select pg_sleep(3); commit;" > "$TMP/p13.rp" 2>&1 ) &
sleep 1
OUT=$(reserve "$OB" 600000)
wait
SUM=$(sql "select coalesce(sum(o.reserved_minor),0) from public.planned_commitment_occurrences o join public.planned_commitments c on c.id=o.commitment_id where c.reserve_account_id='$BANK2' and o.status='upcoming'")
if [ "$(val "$OB")" != "600000" ] && [ "$SUM" -le 100000 ] && echo "$OUT" | grep -qi "P0007\|exceeds\|available"; then
  pass "P13 reserve racing a re-point to a 100,000 account was refused (commitment read after the key): reserved on BANK2=$SUM"
else fail "P13 OB=$(val "$OB") sum_on_BANK2=$SUM out=[$(echo "$OUT" | tail -1 | head -c 160)]"; fi

# ------------------------------------------------------------------ P14 the key is transaction-scoped: nothing advisory survives COMMIT
reset_fixture
LK=$($PSQL "$DB_URL" -qtAX -c "begin; set local role authenticated; $CLAIMS;
  select public.reserve_commitment_occurrence('$U','$OA',1000); update public.planned_commitments set reserve_account_id='$BANK2' where id='$CA'; commit;
  select count(*) from pg_locks where locktype='advisory' and pid=pg_backend_pid();" 2>&1 | tail -1)
if [ "$LK" = "0" ]; then pass "P14 no advisory lock survives COMMIT (reserve + re-point in one pooled-style session)"
else fail "P14 advisory locks still held after COMMIT: [$LK]"; fi

# ------------------------------------------------------------------ P15/P16 each changed account column is locked on its own (third review, F2)
# P12 pointed payment AND funding at the same account, so either term alone covered it. Here one term at a time.
for COL in payment funding; do
  reset_fixture
  ( $PSQL "$DB_URL" -qtAX -c "begin; select 1 from public.accounts where id='$BANK2' for update; select pg_sleep(3);
      select 1 from public.planned_commitment_occurrences where id='$OB' for update; commit;" > "$TMP/p15$COL.p" 2>&1 ) &
  sleep 0.7
  ( as_user "update public.planned_commitments set reserve_account_id='$BANK3', ${COL}_account_id='$BANK2' where id='$CA'" > "$TMP/p15$COL.rp" 2>&1 ) &
  sleep 0.7
  ( reserve "$OB" 1000 > "$TMP/p15$COL.r" 2>&1 ) &
  wait
  ACC=$(sql "select reserve_account_id from public.planned_commitments where id='$CA'")
  if [ "$(val "$OB")" = "1000" ] && [ "$ACC" = "$BANK3" ] && ! grep -qi "deadlock" "$TMP"/p15$COL.*; then
    pass "P15 re-point changing reserve + $COL account only x pay-order x reserve: no deadlock, reserve landed, re-point applied"
  else fail "P15 $COL reserved=$(val "$OB") account=$ACC :: $(cat "$TMP"/p15$COL.* | tr "\n" " " | head -c 500)"; fi
done

# ------------------------------------------------------------------ P17 occurrence moved onto a commitment that is hard-deleted meanwhile
# (the commitment-row KEY SHARE before the key; the app's create-compensation hard-deletes commitments). A held key stands in for
# "another reservation writer", so the moving session queues for the key while the delete arrives.
reset_fixture
sql "update public.planned_commitment_occurrences set reserved_minor=3000 where id='$OA'" >/dev/null
( $PSQL "$DB_URL" -qtAX -c "begin; select pg_advisory_xact_lock(hashtext('reservation'), hashtext('$U')); select pg_sleep(2.5); commit;" > "$TMP/p17.g" 2>&1 ) &
sleep 0.3
( as_user "update public.planned_commitment_occurrences set commitment_id='$CC' where id='$OA'" > "$TMP/p17.h" 2>&1 ) &
sleep 0.5
( reserve "$OC" 1000 > "$TMP/p17.r" 2>&1 ) &
sleep 0.5
( sql "begin; delete from public.planned_commitments where id='$CC'; commit;" > "$TMP/p17.d" 2>&1 ) &
wait
if ! grep -qi "deadlock" "$TMP"/p17.*; then pass "P17 occurrence move x reserve x hard delete of the target commitment: no deadlock"
else fail "P17 :: $(cat "$TMP"/p17.* | tr "\n" " " | head -c 500)"; fi

# ------------------------------------------------------------------ P18 matched_transaction_id changed in the same statement as an un-skip (third review, F1)
reset_fixture
TX='c0ffee06-0000-0000-0000-0000000000f1'; OS='c0ffee06-0000-0000-0000-0000000000e9'
sql "insert into public.transactions (id,user_id,account_id,type,amount_minor,currency,category_id,occurred_at) values ('$TX','$U','$BANK3','expense',100,'INR','$CAT',now());
     insert into public.planned_commitment_occurrences (id,commitment_id,user_id,due_date,amount_minor,reserved_minor,status) values ('$OS','$CB','$U',current_date+20,100000,5000,'skipped');   -- CB, not CC: P17 hard-deletes CC" > "$TMP/p18.setup"
SETUP_OK=$(sql "select (select count(*) from public.transactions where id='$TX') || '/' || (select count(*) from public.planned_commitment_occurrences where id='$OS' and status='skipped' and reserved_minor=5000)")
( $PSQL "$DB_URL" -qtAX -c "begin; select 1 from public.transactions where id='$TX' for update; select pg_sleep(2.5);
    select 1 from public.accounts where id='$BANK2' for update; commit;" > "$TMP/p18.b" 2>&1 ) &            # update_transaction-like
( sleep 0.2; $PSQL "$DB_URL" -qtAX -c "begin; select 1 from public.accounts where id='$BANK2' for update; select pg_sleep(2.0);
    select 1 from public.planned_commitment_occurrences where id='$OB' for update; commit;" > "$TMP/p18.p" 2>&1 ) &   # pay-like
sleep 0.5
( as_user "update public.planned_commitment_occurrences set status='upcoming', matched_transaction_id='$TX' where id='$OS'" > "$TMP/p18.h" 2>&1 ) &
sleep 0.5
( reserve "$OB" 1000 > "$TMP/p18.r" 2>&1 ) &
wait
# vacuity guard: the fixture existed, the crafted un-skip + matched_transaction_id applied, and the reserve landed
APPLIED=$(sql "select status || '/' || coalesce(matched_transaction_id::text,'-') from public.planned_commitment_occurrences where id='$OS'")
if [ "$SETUP_OK" = "1/1" ] && [ "$APPLIED" = "upcoming/$TX" ] && [ "$(val "$OB")" = "1000" ] && ! grep -qi "deadlock" "$TMP"/p18.*; then
  pass "P18 un-skip + matched_transaction_id x update_transaction-order x pay-order x reserve: no deadlock, all three writers applied"
else fail "P18 setup=$SETUP_OK applied=$APPLIED OB=$(val "$OB") :: $(cat "$TMP"/p18.* | tr "\n" " " | head -c 500)"; fi
sql "delete from public.planned_commitment_occurrences where id='$OS'" >/dev/null

echo
echo "=== Results: PASS=$PASS FAIL=$FAIL ==="
[ "$FAIL" = "0" ]
