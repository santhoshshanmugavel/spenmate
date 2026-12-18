#!/usr/bin/env bash
# H2 concurrent-confirmation regression -- LOCAL database only.
#
# Two real database sessions race to confirm the same human-approved transfer.
# Invariant: exactly one transfer executes; the loser either blocks and returns
# the stored idempotent result or is rejected -- never a second transfer.
#
# Usage:
#   DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres \
#     ./supabase/tests/mcp_confirmation_concurrency.sh
#
# Fixtures are committed for the race and removed by the EXIT trap.
set -euo pipefail

DB_URL="${DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
U='99990006-0000-0000-0000-00000000000a'
ACC_FROM='99990006-1000-0000-0000-0000000000a1'
ACC_TO='99990006-1000-0000-0000-0000000000a2'
SESS='99990006-2000-0000-0000-0000000000a1'
CONF='99990006-3000-0000-0000-0000000000a1'
TMP="$(mktemp -d)"
S1_LOG="$TMP/session1.log"
S2_LOG="$TMP/session2.log"

cleanup() {
  psql "$DB_URL" -v ON_ERROR_STOP=1 -q <<SQL || echo "WARNING: fixture cleanup failed for $U" >&2
delete from public.transactions where user_id = '$U';
delete from public.audit_log where user_id = '$U';
delete from public.mcp_transfer_approvals where user_id = '$U';
delete from public.pending_confirmations where user_id = '$U';
delete from public.mcp_sessions where user_id = '$U';
delete from public.accounts where user_id = '$U';
delete from public.security_settings where user_id = '$U';
delete from public.profiles where user_id = '$U';
delete from auth.users where id = '$U';
SQL
  rm -rf "$TMP"
}
trap cleanup EXIT
cleanup
mkdir -p "$TMP"

# ── Seed and obtain a real human approval ─────────────────────────────────
psql "$DB_URL" -v ON_ERROR_STOP=1 -q <<SQL
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
values ('$U','00000000-0000-0000-0000-000000000000','authenticated','authenticated','mcp-race@test.local','x', now(), now(), now(), '{}', '{}');
insert into public.profiles (user_id, display_name) values ('$U','MCP Race') on conflict (user_id) do nothing;
insert into public.accounts (id, user_id, type, name, currency, balance_minor) values
  ('$ACC_FROM','$U','bank','Race Bank','INR',1000000),
  ('$ACC_TO','$U','bank','Race Savings','INR',0);
insert into public.mcp_sessions (id, user_id, client_name, token_hash, scopes, expires_at)
values ('$SESS','$U','Race MCP','hash-race',array['write'], now() + interval '1 day');
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, expires_at)
values ('$CONF','$U','mcp','transfer',
  jsonb_build_object('fromAccountId','$ACC_FROM','toAccountId','$ACC_TO','amountMinor',50000,
    'occurredAt','2026-12-16T10:00:00+05:30','description','Race transfer'),'{}', now() + interval '1 hour');
set role authenticated;
set request.jwt.claims = '{"sub":"$U","role":"authenticated"}';
select public.approve_mcp_transfer('$CONF','$SESS',(select payload from public.pending_confirmations where id='$CONF'));
reset role;
SQL

# ── Session 1 holds the row lock for 3 seconds after executing ────────────
START=$(date +%s)
psql "$DB_URL" -v ON_ERROR_STOP=1 >"$S1_LOG" 2>&1 <<SQL &
begin;
set local role service_role;
select public.confirm_approved_mcp_transfer('$CONF','$SESS');
select pg_sleep(3);
commit;
SQL
S1_PID=$!

sleep 1

# ── Session 2 starts while session 1 still holds the lock ─────────────────
# A rejection is acceptable; what must hold is that no second transfer runs.
if psql "$DB_URL" -v ON_ERROR_STOP=1 >"$S2_LOG" 2>&1 <<SQL
begin;
set local role service_role;
select public.confirm_approved_mcp_transfer('$CONF','$SESS');
commit;
SQL
then
  echo "session 2 returned the stored idempotent result"
else
  echo "session 2 was rejected (acceptable: no second execution)"
fi

wait "$S1_PID"
ELAPSED=$(( $(date +%s) - START ))
if (( ELAPSED < 3 )); then
  echo "FAILED: the race did not overlap (elapsed ${ELAPSED}s, expected >= 3s)" >&2
  exit 1
fi
echo "PASS: sessions overlapped (elapsed ${ELAPSED}s >= 3s lock hold)"

echo "== session 1 =="; cat "$S1_LOG"
echo "== session 2 =="; cat "$S2_LOG"

# ── Assertions ────────────────────────────────────────────────────────────
psql "$DB_URL" -v ON_ERROR_STOP=1 <<'SQL'
do $$
declare legs int; audits int; balance bigint;
begin
  select count(*) into legs from public.transactions
   where user_id = '99990006-0000-0000-0000-00000000000a' and transfer_pair_id is not null;
  select count(*) into audits from public.audit_log
   where user_id = '99990006-0000-0000-0000-00000000000a' and action = 'command_confirmed';
  select balance_minor into balance from public.accounts where id = '99990006-1000-0000-0000-0000000000a1';
  if legs <> 2 then raise exception 'FAILED: expected exactly 2 transfer legs, found %', legs; end if;
  if audits <> 1 then raise exception 'FAILED: expected exactly 1 confirmation audit row, found %', audits; end if;
  if balance <> 950000 then raise exception 'FAILED: source debited more than once (%)', balance; end if;
  if (select balance_minor from public.accounts where id = '99990006-1000-0000-0000-0000000000a2') <> 50000 then
    raise exception 'FAILED: destination was not credited exactly once';
  end if;
  raise notice 'PASS: exactly one transfer executed under concurrency';
end $$;
SQL
