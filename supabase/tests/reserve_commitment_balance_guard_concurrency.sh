#!/usr/bin/env bash
# Smart Save balance-guard concurrency regression -- LOCAL database only.
#
# Precondition: the corrected reserve_commitment_occurrence function must be
# installed in the target database (a two-session race cannot be rollback-only).
# The Lead installs it temporarily and restores the original definition after.
#
# Usage:
#   DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres \
#     ./supabase/tests/reserve_commitment_balance_guard_concurrency.sh
set -euo pipefail

DB_URL="${DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
case "$DB_URL" in
  *127.0.0.1*|*localhost*) ;;
  *) echo "refusing a non-local DB_URL" >&2; exit 2 ;;
esac
U='99990013-0000-0000-0000-00000000000a'
ACC='99990013-1000-0000-0000-0000000000a1'
COMMITMENT='99990013-2000-0000-0000-0000000000a1'
OCC='99990013-3000-0000-0000-0000000000a1'
TMP="$(mktemp -d)"
S1_LOG="$TMP/session1.log"
S2_LOG="$TMP/session2.log"

cleanup() {
  psql -X "$DB_URL" -v ON_ERROR_STOP=1 -q <<SQL || echo "WARNING: cleanup failed for $U" >&2
delete from public.planned_commitment_occurrences where user_id = '$U';
delete from public.planned_commitments where user_id = '$U';
delete from public.smart_save_pools where user_id = '$U';
delete from public.accounts where user_id = '$U';
delete from public.security_settings where user_id = '$U';
delete from public.profiles where user_id = '$U';
delete from auth.users where id = '$U';
SQL
  [ -d "$TMP" ] && rm -rf "$TMP"
}
trap cleanup EXIT
cleanup
mkdir -p "$TMP"

psql -X "$DB_URL" -v ON_ERROR_STOP=1 -q <<SQL
do \$\$
begin
  if (select prosrc from pg_proc where oid='public.reserve_commitment_occurrence(uuid,uuid,bigint)'::regprocedure)
     not like '%coalesce(sum(%' then
    raise exception 'the corrected function is not installed; apply 20261217000004 first';
  end if;
end \$\$;
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
values ('$U','00000000-0000-0000-0000-000000000000','authenticated','authenticated','race-reserve@test.local','x', now(), now(), now(), '{}', '{}');
insert into public.profiles (user_id, display_name) values ('$U','Race Reserve') on conflict (user_id) do nothing;
insert into public.accounts (id, user_id, type, name, currency, balance_minor)
values ('$ACC','$U','bank','Race Reserve Bank','INR',100000);
insert into public.planned_commitments (id, user_id, name, amount_minor, currency, payment_frequency, next_payment_date, reserve_account_id)
values ('$COMMITMENT','$U','Race Commitment',200000,'INR','monthly','2026-12-20','$ACC');
insert into public.planned_commitment_occurrences (id, commitment_id, user_id, due_date, amount_minor, reserved_minor, status)
values ('$OCC','$COMMITMENT','$U','2026-12-20',200000,0,'upcoming');
SQL

run_reserve() {
  psql -X "$DB_URL" -v ON_ERROR_STOP=1 <<SQL
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"$U","role":"authenticated"}';
select public.reserve_commitment_occurrence('$U','$OCC',60000);
select pg_sleep(3);
commit;
SQL
}

START=$(date +%s)
run_reserve >"$S1_LOG" 2>&1 &
S1_PID=$!
sleep 1

S2_START=$(date +%s)
if run_reserve >"$S2_LOG" 2>&1; then
  echo "session 2 returned a result (must be the safe/rejected path)"
else
  echo "session 2 was rejected (acceptable: no second reservation)"
fi
S2_ELAPSED=$(( $(date +%s) - S2_START ))
wait "$S1_PID"
ELAPSED=$(( $(date +%s) - START ))

if (( S2_ELAPSED < 2 )); then
  echo "FAILED: session 2 did not block on session 1's lock (${S2_ELAPSED}s)" >&2
  exit 1
fi
if ! grep -q "exceed available balance" "$S2_LOG"; then
  echo "FAILED: session 2 was not rejected by the balance guard" >&2
  exit 1
fi
echo "PASS: session 2 blocked ${S2_ELAPSED}s and was rejected by the balance guard"

echo "== session 1 =="; grep -E "reserve_commitment_occurrence|ERROR|reserved_minor" "$S1_LOG" | head -3
echo "== session 2 =="; grep -E "reserve_commitment_occurrence|ERROR|exceed available" "$S2_LOG" | head -3

if (( ELAPSED < 3 )); then
  echo "FAILED: sessions did not overlap (elapsed ${ELAPSED}s)" >&2
  exit 1
fi

psql -X "$DB_URL" -v ON_ERROR_STOP=1 <<SQL
do \$\$
declare v_reserved bigint;
begin
  select reserved_minor into v_reserved from public.planned_commitment_occurrences
   where id = '$OCC';
  if v_reserved is distinct from 60000 then
    raise exception 'FAILED: expected exactly one reservation of 60000, found %', v_reserved;
  end if;
  raise notice 'PASS: exactly one concurrent reservation succeeded (%)', v_reserved;
end \$\$;
SQL

echo "PASS: concurrency preserved the balance guard (elapsed ${ELAPSED}s)"
