#!/usr/bin/env bash
# Real multi-session concurrency + crash tests for public.accept_gmail_candidate_atomic.
#
# Every session below is an INDEPENDENT PostgreSQL backend (a separate `psql`
# process), not a mock and not a single-session simulation:
#
#   1. Forced overlap   S1 holds its transaction open after the function returned;
#                       S2 calls the function for the SAME candidate meanwhile.
#                       Proves S2 is blocked on S1's row lock (observed in
#                       pg_stat_activity / pg_blocking_pids), then returns the
#                       SAME transaction. Exactly one transaction, one balance
#                       movement, one audit record.
#   2. Simultaneous     A third session holds an advisory-lock gate; S1 and S2 wait
#      start (N rounds) on it and are released together. Roles alternate:
#                       service_role+service_role, authenticated+service_role,
#                       authenticated+authenticated. Every round must yield exactly
#                       one transaction and identical results for both callers.
#   3. Crash            S1 creates the transaction inside the function and is then
#                       killed with pg_terminate_backend before COMMIT. PostgreSQL
#                       must roll back both writes (no orphan transaction, candidate
#                       still pending, no money moved); a retry then succeeds once.
#   4. Holder dies      S1 holds the candidate lock, S2 is blocked behind it (observed
#                       in pg_blocking_pids), then S1 is killed. S2 must wake up, see a
#                       still-pending candidate and create exactly one transaction.
#
# Fixtures are COMMITTED (separate sessions cannot see uncommitted rows) and removed
# by the EXIT trap. They are tagged with the e-mail domain acceptance-concurrency.invalid.
#
# Usage:   bash supabase/tests/gmail_candidate_acceptance_concurrency.sh
# Prereqs: `npx supabase start`, migrations through 20261221000006, Docker.
# Env:     DB_CONTAINER (default supabase_db_spencare), ROUNDS (default 12)
# Exit 0 = every check passed.

set -u
DB_CONTAINER=${DB_CONTAINER:-supabase_db_spencare}
ROUNDS=${ROUNDS:-12}
GATE_KEY=424242
AMOUNT=1500
START_BALANCE=100000000
WORK=$(mktemp -d "${TMPDIR:-/tmp}/gmail-acc-conc.XXXXXX")
PASS=0
FAIL=0

psql_ctl() { docker exec -i "$DB_CONTAINER" psql -U postgres -d postgres -X -q -A -t -v ON_ERROR_STOP=1 "$@"; }
q()        { psql_ctl -c "$1"; }

pass() { echo "PASS  $1"; PASS=$((PASS + 1)); }
fail() { echo "FAIL  $1"; FAIL=$((FAIL + 1)); }
check() { if [ "$2" = "$3" ]; then pass "$1"; else fail "$1 (expected '$2', got '$3')"; fi; }

USER_ID=""
cleanup() {
  [ -z "$USER_ID" ] && { rm -rf "$WORK"; return; }
  psql_ctl >/dev/null 2>&1 <<SQL
delete from public.audit_log where user_id = '$USER_ID';
-- candidates first: they reference transactions (created_transaction_id FK)
delete from public.gmail_financial_candidates where user_id = '$USER_ID';
delete from public.transactions where user_id = '$USER_ID';
do \$\$
declare r record; pass int;
begin
  -- Delete from every table that references the fixture user (non-cascading FKs),
  -- retrying so inter-table dependencies resolve; then the user itself.
  for pass in 1..6 loop
    for r in select c.conrelid::regclass as t, a.attname as col
               from pg_constraint c
               join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
              where c.contype = 'f' and c.confrelid = 'auth.users'::regclass
                and c.confdeltype <> 'c' and c.conrelid <> 'auth.users'::regclass loop
      begin
        execute format('delete from %s where %I = %L', r.t, r.col, '$USER_ID');
      exception when foreign_key_violation then null;
      end;
    end loop;
  end loop;
  delete from auth.users where id = '$USER_ID';
end \$\$;
SQL
  local left
  left=$(q "select (select count(*) from auth.users where id = '$USER_ID') + (select count(*) from public.transactions where user_id = '$USER_ID') + (select count(*) from public.gmail_financial_candidates where user_id = '$USER_ID')" 2>/dev/null)
  echo "cleanup: fixture rows remaining = ${left:-unknown} (expected 0)"
  rm -rf "$WORK"
}
trap cleanup EXIT

# ── fixtures ────────────────────────────────────────────────────────────────
if ! docker exec "$DB_CONTAINER" true >/dev/null 2>&1; then echo "FAIL  database container $DB_CONTAINER is not running"; exit 2; fi
if [ "$(q "select count(*) from pg_proc where proname='accept_gmail_candidate_atomic'")" != "1" ]; then
  echo "FAIL  accept_gmail_candidate_atomic is missing - apply migrations first"; exit 2
fi

USER_ID=$(q "insert into auth.users(id, email) values (gen_random_uuid(), 'cc-' || floor(random()*1e9)::bigint || '@acceptance-concurrency.invalid') returning id")
ACCOUNT_ID=$(q "insert into public.accounts(user_id, type, name, currency, balance_minor) values ('$USER_ID', 'bank', 'Concurrency Bank', 'INR', $START_BALANCE) returning id")
CATEGORY_ID=$(q "insert into public.categories(user_id, name) values ('$USER_ID', 'Concurrency Category') returning id")
echo "fixtures: user=$USER_ID account=$ACCOUNT_ID"

new_candidate() { # prints a new pending expense candidate id
  q "insert into public.gmail_financial_candidates(user_id, gmail_message_id, sender, parser_version, candidate_type, direction, confidence_score)
     values ('$USER_ID', 'conc-' || gen_random_uuid(), 'bank@example.invalid', 'test@1', 'transaction', 'expense', 0.9) returning id"
}
balance()      { q "select balance_minor from public.accounts where id = '$ACCOUNT_ID'"; }
txn_count()    { q "select count(*) from public.transactions where user_id = '$USER_ID' and deleted_at is null"; }
cand_field()   { q "select $2 from public.gmail_financial_candidates where id = '$1'"; }

session_sql() { # role(svc|auth) label candidate hold_seconds [barrier_key]
  local role="$1" label="$2" cand="$3" hold="$4" barrier="${5:-0}" db_role claims
  if [ "$role" = auth ]; then
    db_role=authenticated; claims="{\"role\":\"authenticated\",\"sub\":\"$USER_ID\"}"
  else
    db_role=service_role;  claims='{"role":"service_role"}'
  fi
  cat <<SQL
select pg_backend_pid() as pid \gset
select 'PID|$label|' || :'pid';
begin;
$( [ "$barrier" != 0 ] && echo "select pg_advisory_lock_shared($barrier);" )
set local role $db_role;
select set_config('request.jwt.claims', '$claims', true) \g /dev/null
select clock_timestamp() as t_start \gset
select public.accept_gmail_candidate_atomic('$USER_ID', '$cand', '$ACCOUNT_ID', '$CATEGORY_ID', $AMOUNT, '2026-12-11T00:00:00+05:30')->'transaction'->>'id' as txn_id \gset
select clock_timestamp() as t_end \gset
/* hold-open */ select pg_sleep($hold);
commit;
select 'RESULT|$label|$role|' || :'txn_id' || '|' || :'t_start' || '|' || :'t_end';
SQL
}
field() { grep "^RESULT|$2|" "$1" 2>/dev/null | head -1 | cut -d'|' -f"$3"; }

# ── 1. Forced overlap ───────────────────────────────────────────────────────
echo ""
echo "== 1. Forced overlap: two sessions, same candidate, first one holds its transaction open =="
CAND=$(new_candidate)
BAL0=$(balance); TXN0=$(txn_count)
session_sql svc S1 "$CAND" 5 | psql_ctl > "$WORK/s1.out" 2>&1 &
P1=$!
sleep 1.5
session_sql auth S2 "$CAND" 0 | psql_ctl > "$WORK/s2.out" 2>&1 &
P2=$!
sleep 1.5
# While S1 still holds its open transaction, S2 must be blocked on the candidate row lock.
S1_PID=$(grep '^PID|S1|' "$WORK/s1.out" | cut -d'|' -f3)
S2_PID=$(grep '^PID|S2|' "$WORK/s2.out" | cut -d'|' -f3)
BLOCK=$(q "select wait_event_type || '/' || wait_event || ' blocked_by=' || pg_blocking_pids(pid)::text from pg_stat_activity where pid = ${S2_PID:-0}")
echo "observed S2 (pid ${S2_PID:-?}) while S1 (pid ${S1_PID:-?}) holds its transaction: $BLOCK"
case "$BLOCK" in
  "Lock/"*"blocked_by={${S1_PID}}"*) pass "S2 is blocked on S1's row lock (wait_event Lock, blocked by S1's backend)";;
  *) fail "S2 was not observed blocked by S1 (got: '$BLOCK')";;
esac
wait $P1; wait $P2
T1=$(field "$WORK/s1.out" S1 4); T2=$(field "$WORK/s2.out" S2 4)
E1=$(field "$WORK/s1.out" S1 6); E2=$(field "$WORK/s2.out" S2 6)
[ -n "$T1" ] && [ -n "$T2" ] || { fail "a session produced no result"; cat "$WORK/s1.out" "$WORK/s2.out"; }
check "both callers received the SAME transaction id" "$T1" "$T2"
check "exactly one transaction was created" "$((TXN0 + 1))" "$(txn_count)"
check "balance moved exactly once (-$AMOUNT)" "$((BAL0 - AMOUNT))" "$(balance)"
check "candidate is accepted and linked to that transaction" "accepted|$T1" "$(q "select review_status || '|' || created_transaction_id from public.gmail_financial_candidates where id = '$CAND'")"
check "exactly one audit record for the transaction" "1" "$(q "select count(*) from public.audit_log where entity_id = '$T1' and action = 'create_transaction'")"
LAG=$(q "select extract(epoch from ('$E2'::timestamptz - '$E1'::timestamptz))::numeric(10,2)")
if [ "$(q "select ($LAG) >= 2.5")" = "t" ]; then pass "S2 only returned after S1 committed (S2 finished ${LAG}s after S1's function returned)"; else fail "S2 did not wait for S1 (lag ${LAG}s)"; fi

# ── 2. Simultaneous start, many rounds, alternating roles ───────────────────
echo ""
echo "== 2. Simultaneous start: $ROUNDS rounds released together by an advisory-lock gate =="
BAL0=$(balance); TXN0=$(txn_count); BAD=0
r=1
while [ "$r" -le "$ROUNDS" ]; do
  CAND=$(new_candidate)
  case $((r % 3)) in 0) ROLE_A=svc; ROLE_B=svc;; 1) ROLE_A=auth; ROLE_B=svc;; 2) ROLE_A=auth; ROLE_B=auth;; esac
  psql_ctl -c "select pg_advisory_lock($GATE_KEY); select pg_sleep(2.2);" >/dev/null 2>&1 &
  GATE=$!
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    [ "$(q "select count(*) from pg_locks where locktype='advisory' and objid=$GATE_KEY and mode='ExclusiveLock' and granted")" = "1" ] && break
    sleep 0.2
  done
  session_sql "$ROLE_A" "R${r}A" "$CAND" 0 "$GATE_KEY" | psql_ctl > "$WORK/r${r}a.out" 2>&1 &
  PA=$!
  session_sql "$ROLE_B" "R${r}B" "$CAND" 0 "$GATE_KEY" | psql_ctl > "$WORK/r${r}b.out" 2>&1 &
  PB=$!
  wait $PA; wait $PB; wait $GATE
  TA=$(field "$WORK/r${r}a.out" "R${r}A" 4); TB=$(field "$WORK/r${r}b.out" "R${r}B" 4)
  LINK=$(cand_field "$CAND" "created_transaction_id")
  if [ -z "$TA" ] || [ "$TA" != "$TB" ] || [ "$TA" != "$LINK" ]; then
    BAD=$((BAD + 1)); echo "  round $r ($ROLE_A+$ROLE_B): INCONSISTENT a='$TA' b='$TB' link='$LINK'"; head -3 "$WORK/r${r}a.out" "$WORK/r${r}b.out"
  fi
  r=$((r + 1))
done
check "all $ROUNDS rounds: both callers got the same transaction, equal to the candidate's link" "0" "$BAD"
check "exactly one transaction per round (no duplicates, no orphans)" "$((TXN0 + ROUNDS))" "$(txn_count)"
check "balance moved exactly $ROUNDS times (-$((AMOUNT * ROUNDS)))" "$((BAL0 - AMOUNT * ROUNDS))" "$(balance)"
check "no candidate is left pending or unlinked in the rounds" "0" "$(q "select count(*) from public.gmail_financial_candidates where user_id='$USER_ID' and gmail_message_id like 'conc-%' and (review_status <> 'accepted' or created_transaction_id is null)")"
check "audit records equal transactions" "$(txn_count)" "$(q "select count(*) from public.audit_log where user_id='$USER_ID' and action='create_transaction'")"
check "no two candidates link to one transaction" "0" "$(q "select count(*) from (select created_transaction_id from public.gmail_financial_candidates where user_id='$USER_ID' and created_transaction_id is not null group by 1 having count(*) > 1) d")"

# ── 3. Crash: kill the backend after the function ran, before COMMIT ────────
echo ""
echo "== 3. Crash: pg_terminate_backend after create_transaction + candidate update, before COMMIT =="
CAND=$(new_candidate)
BAL0=$(balance); TXN0=$(txn_count)
session_sql svc CRASH "$CAND" 60 | psql_ctl > "$WORK/crash.out" 2>&1 &
PC=$!
VICTIM=""
for _ in $(seq 1 40); do
  VICTIM=$(q "select pid from pg_stat_activity where query like '%hold-open%' and state='active' and pid <> pg_backend_pid() limit 1")
  [ -n "$VICTIM" ] && break
  sleep 0.25
done
echo "session in the open transaction (function already executed): pid ${VICTIM:-?}"
check "the session reached the open-transaction point" "1" "$([ -n "$VICTIM" ] && echo 1 || echo 0)"
check "the uncommitted work is invisible to other sessions (candidate still pending)" "pending|" "$(q "select review_status || '|' || coalesce(created_transaction_id::text,'') from public.gmail_financial_candidates where id = '$CAND'")"
q "select pg_terminate_backend(${VICTIM:-0})" >/dev/null
wait $PC 2>/dev/null
check "after the kill the candidate is still pending and unlinked" "pending|" "$(q "select review_status || '|' || coalesce(created_transaction_id::text,'') from public.gmail_financial_candidates where id = '$CAND'")"
check "no orphan transaction was left behind" "$TXN0" "$(txn_count)"
check "no money moved" "$BAL0" "$(balance)"
check "no audit record without a transaction (the rolled-back attempt left none)" "0" "$(q "select count(*) from public.audit_log where user_id='$USER_ID' and action='create_transaction' and entity_id not in (select id from public.transactions where user_id='$USER_ID')")"
check "the killed session printed no result" "0" "$(grep -c '^RESULT|CRASH|' "$WORK/crash.out")"
session_sql svc RETRY "$CAND" 0 | psql_ctl > "$WORK/retry.out" 2>&1
TR=$(field "$WORK/retry.out" RETRY 4)
check "the retry succeeds and creates exactly one transaction" "$((TXN0 + 1))" "$(txn_count)"
check "the retry's transaction is the candidate's link" "$TR" "$(cand_field "$CAND" created_transaction_id)"
check "money moved exactly once after the retry" "$((BAL0 - AMOUNT))" "$(balance)"
session_sql svc RETRY2 "$CAND" 0 | psql_ctl > "$WORK/retry2.out" 2>&1
check "a second retry replays the same transaction (no duplicate)" "$TR" "$(field "$WORK/retry2.out" RETRY2 4)"
check "still exactly one transaction for the crashed candidate" "$((TXN0 + 1))" "$(txn_count)"

# ── 4. The lock holder dies while another session is waiting on it ──────────
echo ""
echo "== 4. Lock holder killed while a second session is blocked behind it =="
CAND=$(new_candidate)
BAL0=$(balance); TXN0=$(txn_count)
session_sql svc HOLDER "$CAND" 60 | psql_ctl > "$WORK/holder.out" 2>&1 &
PH=$!
HPID=""
for _ in $(seq 1 40); do
  HPID=$(q "select pid from pg_stat_activity where query like '%hold-open%' and state='active' and pid <> pg_backend_pid() limit 1")
  [ -n "$HPID" ] && break
  sleep 0.25
done
check "the holder reached its open-transaction point (function executed, lock held)" "1" "$([ -n "$HPID" ] && echo 1 || echo 0)"
session_sql auth WAITER "$CAND" 0 | psql_ctl > "$WORK/waiter.out" 2>&1 &
PW=$!
WPID=""
for _ in $(seq 1 40); do
  WPID=$(grep '^PID|WAITER|' "$WORK/waiter.out" 2>/dev/null | cut -d'|' -f3)
  [ -n "$WPID" ] && break
  sleep 0.25
done
BLOCKED=0
for _ in $(seq 1 40); do
  BLOCKED=$(q "select count(*) from pg_stat_activity where pid = ${WPID:-0} and wait_event_type = 'Lock' and ${HPID:-0} = any(pg_blocking_pids(pid))")
  [ "$BLOCKED" = "1" ] && break
  sleep 0.25
done
check "the waiter is blocked behind the holder (Lock wait, blocked by the holder's backend)" "1" "$BLOCKED"
q "select pg_terminate_backend(${HPID:-0})" >/dev/null
wait $PH 2>/dev/null
wait $PW
TW=$(field "$WORK/waiter.out" WAITER 4)
check "the waiter completed after the holder died and returned a transaction" "1" "$([ -n "$TW" ] && echo 1 || echo 0)"
check "exactly one transaction exists for the candidate" "$((TXN0 + 1))" "$(txn_count)"
check "the candidate is linked to the waiter's transaction" "$TW" "$(cand_field "$CAND" created_transaction_id)"
check "money moved exactly once" "$((BAL0 - AMOUNT))" "$(balance)"
check "the killed holder printed no result" "0" "$(grep -c '^RESULT|HOLDER|' "$WORK/holder.out")"
check "exactly one audit record, belonging to the surviving transaction" "1" "$(q "select count(*) from public.audit_log where entity_id = '$TW' and action = 'create_transaction'")"

echo ""
echo "== Summary: $PASS passed, $FAIL failed =="
[ "$FAIL" -eq 0 ]
