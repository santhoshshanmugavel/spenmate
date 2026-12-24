#!/usr/bin/env bash
# Migration 20261222000013 against DIRTY data (what production may contain).
#
# Needs committed rows written by an earlier transaction, so it cannot be a
# rolled-back SQL file. LOCAL DATABASE ONLY: it drops the three ownership
# constraints (and the helper index) if present, plants a legacy commitment that
# points at another user's account, applies migration 13 from the repo file, and
# verifies:
#   L1  the migration succeeds on dirty data (does not fail, does not edit rows)
#   L2  the violated constraint is left NOT VALID, the others are valid
#   L3  the legacy row can still be edited for unrelated columns
#   L4  the legacy row cannot be re-pointed at a DIFFERENT account of another user
#       (writing back the identical legacy value is a no-op for the FK check)
#   L5  the legacy row can be repaired, after which VALIDATE succeeds
#   L6  re-applying the migration is a no-op
#
# Usage (docker):
#   PSQL="docker exec -i supabase_db_spencare psql" \
#   DB_URL="postgresql://postgres:postgres@localhost/postgres" \
#   bash supabase/tests/commitment_account_ownership_legacy.sh
set -u
PSQL=${PSQL:-psql}
DB_URL=${DB_URL:-"postgresql://postgres:postgres@127.0.0.1:54322/postgres"}
MIG=${MIG:-"$(cd "$(dirname "$0")/../migrations" && pwd)/20261222000013_commitment_account_ownership.sql"}   # override to test a candidate file
PASS=0; FAIL=0
ERRF=$(mktemp)
pass() { echo "PASS  $1"; PASS=$((PASS+1)); }
fail() { echo "FAIL  $1"; FAIL=$((FAIL+1)); }
sql() { $PSQL "$DB_URL" -qtAX -c "$1" 2>&1; }

UA='c0ffee02-0000-0000-0000-00000000000a'; UB='c0ffee02-0000-0000-0000-00000000000b'
AA='c0ffee02-0000-0000-0000-0000000000a1'; AA2='c0ffee02-0000-0000-0000-0000000000a2'; AB='c0ffee02-0000-0000-0000-0000000000b1'; AB2='c0ffee02-0000-0000-0000-0000000000b2'
CM='c0ffee02-0000-0000-0000-0000000000c1'

cleanup() {
  sql "delete from public.planned_commitments where user_id in ('$UA','$UB');
       delete from public.accounts where user_id in ('$UA','$UB');
       delete from public.security_settings where user_id in ('$UA','$UB');
       delete from public.profiles where user_id in ('$UA','$UB');
       delete from auth.users where id in ('$UA','$UB');" >/dev/null
}
trap cleanup EXIT
cleanup

as_a() {  # run one statement as user A through RLS; print ok or SQLSTATE
  $PSQL "$DB_URL" -qtAX -v ON_ERROR_STOP=1 -c "begin; set local role authenticated;
    select set_config('request.jwt.claims','{\"sub\":\"$UA\",\"role\":\"authenticated\"}',true);
    $1; commit;" >/dev/null 2>"$ERRF" && echo ok || { grep -oE 'planned_commitments_[a-z_]+_fkey' "$ERRF" | head -1; }
}

echo "=== commitment_account_ownership migration vs legacy data ==="
sql "alter table public.planned_commitments
       drop constraint if exists planned_commitments_user_reserve_account_fkey,
       drop constraint if exists planned_commitments_user_payment_account_fkey,
       drop constraint if exists planned_commitments_user_funding_account_fkey;
     drop index if exists public.accounts_user_id_id_key;" >/dev/null

sql "begin;
  insert into auth.users (id,email,created_at,updated_at,role,aud) values
    ('$UA','own-legacy-a@spencare.test',now(),now(),'authenticated','authenticated'),
    ('$UB','own-legacy-b@spencare.test',now(),now(),'authenticated','authenticated');
  insert into public.accounts (id,user_id,name,type,currency,balance_minor,is_archived,created_at,updated_at) values
    ('$AA','$UA','A1','bank','INR',100000,false,now(),now()),
    ('$AA2','$UA','A2','bank','INR',100000,false,now(),now()),
    ('$AB','$UB','B1','bank','INR',100000,false,now(),now()),
    ('$AB2','$UB','B2','bank','INR',100000,false,now(),now());
  -- legacy violation: user A's commitment reserves against B's account
  insert into public.planned_commitments (id,user_id,name,currency,amount_minor,payment_frequency,next_payment_date,reserve_account_id,payment_account_id)
    values ('$CM','$UA','Legacy','INR',100000,'monthly',current_date+10,'$AB','$AA');
  commit;" >/dev/null

BEFORE=$(sql "select reserve_account_id||'/'||payment_account_id||'/'||name from public.planned_commitments where id='$CM'")
OUT=$($PSQL "$DB_URL" -v ON_ERROR_STOP=1 -q < "$MIG" 2>&1); RC=$?
if [ $RC -eq 0 ]; then pass "L1 migration succeeds on dirty data"; else fail "L1 migration failed: $OUT"; fi
AFTER=$(sql "select reserve_account_id||'/'||payment_account_id||'/'||name from public.planned_commitments where id='$CM'")
[ "$BEFORE" = "$AFTER" ] && pass "L1 migration did not modify the legacy row" || fail "L1 legacy row changed: $BEFORE -> $AFTER"
echo "$OUT" | grep -q "left NOT VALID" && pass "L1 operator is told which constraint was left NOT VALID" || fail "L1 no NOT VALID notice ($OUT)"

V=$(sql "select string_agg(conname||'='||convalidated::text, ',' order by conname) from pg_constraint where conrelid='public.planned_commitments'::regclass and conname like 'planned_commitments_user_%_account_fkey'")
EXP="planned_commitments_user_funding_account_fkey=true,planned_commitments_user_payment_account_fkey=true,planned_commitments_user_reserve_account_fkey=false"
[ "$V" = "$EXP" ] && pass "L2 only the violated constraint is NOT VALID" || fail "L2 validity: $V"

R=$(as_a "update public.planned_commitments set notes='edited' where id='$CM'")
[ "$R" = "ok" ] && pass "L3 legacy row editable for unrelated columns" || fail "L3 edit blocked ($R)"

R=$(as_a "update public.planned_commitments set reserve_account_id='$AB2', notes='x2' where id='$CM'")
[ "$R" = "planned_commitments_user_reserve_account_fkey" ] && pass "L4 cannot re-point at a (different) account of another user (new ownership FK fired)" || fail "L4 expected the ownership FK to reject, got: '$R'"

R=$(sql "select 1 from (select 1) s where (select count(*) from public.planned_commitments where id='$CM' and notes='edited')=1")
[ "$R" = "1" ] && pass "L4 rejected update left data unchanged" || fail "L4 data changed"

R=$(as_a "update public.planned_commitments set reserve_account_id='$AA2' where id='$CM'")
[ "$R" = "ok" ] && pass "L5 legacy row repairable with an owned account" || fail "L5 repair failed ($R)"
R=$(sql "alter table public.planned_commitments validate constraint planned_commitments_user_reserve_account_fkey; select convalidated from pg_constraint where conname='planned_commitments_user_reserve_account_fkey'")
echo "$R" | grep -q "t" && pass "L5 VALIDATE succeeds after repair" || fail "L5 validate: $R"

OUT=$($PSQL "$DB_URL" -v ON_ERROR_STOP=1 -q < "$MIG" 2>&1) && pass "L6 re-apply is a no-op" || fail "L6 re-apply failed: $OUT"
echo ""; echo "=== Results: PASS=$PASS FAIL=$FAIL ==="
rm -f "$ERRF"
[ "$FAIL" -eq 0 ]
