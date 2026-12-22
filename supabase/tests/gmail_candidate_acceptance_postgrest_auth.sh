#!/usr/bin/env bash
# End-to-end authorization test for public.accept_gmail_candidate_atomic through the
# REAL HTTP stack (Kong -> PostgREST -> Postgres) with real tokens - not psql, not
# simulated claims. It verifies what PostgREST actually puts into auth.role() /
# auth.uid() / the database role for each credential type, and that the function's
# fail-closed matrix holds over the wire.
#
#   anon key                          -> 401/403, 42501 permission denied (grant level)
#   user JWT, own user id             -> 200, transaction created, replay returns same one
#   user JWT, ANOTHER user's id       -> 403 not_authorized (42501), nothing written
#   user JWT, own id, other's cand.   -> not_found, nothing written
#   service_role key (legacy JWT)     -> 200 (intended server-side path)
#   service_role key, wrong owner     -> not_found, nothing written
#   `authenticated` JWT with NO sub   -> 403 not_authorized (the null-uid gap), nothing written
#   service_role-claim JWT signed with a WRONG secret -> rejected by PostgREST (401)
#   validly signed JWT naming role postgres / supabase_admin / authenticator / a role
#     that does not exist             -> 401/403, nothing written
#   new-style sb_secret_ key (when the stack provides one) -> 200
#
# Usage:   bash supabase/tests/gmail_candidate_acceptance_postgrest_auth.sh
# Prereqs: `npx supabase start`, migrations through 20261221000006, Docker, python3, curl.
# Credentials: read from the running LOCAL stack (`supabase status -o env`) at run time.
#          Nothing key-shaped is stored in this file, nothing is echoed, and requests carry
#          the keys on curl's stdin config (-K -), not in the process list. Export ANON_KEY,
#          SERVICE_KEY and JWT_SECRET (and optionally SECRET_KEY) to override.
# Safety:  refuses to run unless the URLs point at localhost: it writes its fixtures straight
#          into the local database container.
# Env:     REST_URL, AUTH_URL, DB_CONTAINER (default supabase_db_spencare).
# Exit 0 = every check passed.

set -u
REST_URL=${REST_URL:-"http://127.0.0.1:54321/rest/v1"}
AUTH_URL=${AUTH_URL:-"http://127.0.0.1:54321/auth/v1"}
DB_CONTAINER=${DB_CONTAINER:-supabase_db_spencare}

for candidate_url in "$REST_URL" "$AUTH_URL"; do
  case "$candidate_url" in
    http://127.0.0.1:*|http://localhost:*) ;;
    *) echo "FAIL  refusing to run against a non-local URL ($candidate_url): this script writes fixtures into the local database"; exit 2;;
  esac
done

ANON_KEY=${ANON_KEY:-}; SERVICE_KEY=${SERVICE_KEY:-}; JWT_SECRET=${JWT_SECRET:-}; SECRET_KEY=${SECRET_KEY:-}
if [ -z "$ANON_KEY" ] || [ -z "$SERVICE_KEY" ] || [ -z "$JWT_SECRET" ]; then
  ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
  if command -v supabase >/dev/null 2>&1; then
    STACK_ENV=$(cd "$ROOT" && supabase status -o env 2>/dev/null)
  else
    STACK_ENV=$(cd "$ROOT" && npx --no-install supabase status -o env 2>/dev/null)
  fi
  stack_value() { printf '%s\n' "$STACK_ENV" | grep -E "^$1=" | head -1 | cut -d= -f2- | tr -d '"'; }
  [ -n "$ANON_KEY" ]    || ANON_KEY=$(stack_value ANON_KEY)
  [ -n "$SERVICE_KEY" ] || SERVICE_KEY=$(stack_value SERVICE_ROLE_KEY)
  [ -n "$JWT_SECRET" ]  || JWT_SECRET=$(stack_value JWT_SECRET)
  [ -n "$SECRET_KEY" ]  || SECRET_KEY=$(stack_value SECRET_KEY)
  unset STACK_ENV
fi
if [ -z "$ANON_KEY" ] || [ -z "$SERVICE_KEY" ] || [ -z "$JWT_SECRET" ]; then
  echo "FAIL  could not read the local stack credentials - is 'supabase start' running for this project?"; exit 2
fi

AMOUNT=2500
START_BALANCE=50000000
WORK=$(mktemp -d "${TMPDIR:-/tmp}/gmail-acc-pgrst.XXXXXX")
PASS=0
FAIL=0

psql_ctl() { docker exec -i "$DB_CONTAINER" psql -U postgres -d postgres -X -q -A -t -v ON_ERROR_STOP=1 "$@"; }
q()        { psql_ctl -c "$1"; }
pass() { echo "PASS  $1"; PASS=$((PASS + 1)); }
fail() { echo "FAIL  $1"; FAIL=$((FAIL + 1)); }
check() { if [ "$2" = "$3" ]; then pass "$1"; else fail "$1 (expected '$2', got '$3')"; fi; }

U1=""; U2=""
cleanup() {
  for u in "$U1" "$U2"; do
    [ -z "$u" ] && continue
    psql_ctl >/dev/null 2>&1 <<SQL
delete from public.audit_log where user_id = '$u';
-- candidates first: they reference transactions (created_transaction_id FK)
delete from public.gmail_financial_candidates where user_id = '$u';
delete from public.transactions where user_id = '$u';
do \$\$
declare r record; pass int;
begin
  -- Delete from every table that references the fixture user (non-cascading FKs),
  -- retrying so inter-table dependencies resolve; then the user itself.
  for pass in 1..6 loop
    for r in select c.conrelid::regclass as t, a.attname as col
               from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
              where c.contype = 'f' and c.confrelid = 'auth.users'::regclass
                and c.confdeltype <> 'c' and c.conrelid <> 'auth.users'::regclass loop
      begin execute format('delete from %s where %I = %L', r.t, r.col, '$u');
      exception when foreign_key_violation then null; end;
    end loop;
  end loop;
  delete from auth.users where id = '$u';
end \$\$;
SQL
  done
  local left
  left=$(q "select count(*) from auth.users where email like '%postgrest-acceptance.invalid'" 2>/dev/null)
  echo "cleanup: fixture users remaining = ${left:-unknown} (expected 0)"
  rm -rf "$WORK"
}
trap cleanup EXIT

for tool in curl python3; do command -v $tool >/dev/null 2>&1 || { echo "FAIL  $tool is required"; exit 2; }; done

# curl with the credentials supplied as a config on stdin (curl -K -), so key material
# never appears in the process list.  $1 = apikey, $2 = bearer token or empty, rest = curl args.
http() {
  local apikey="$1" bearer="$2"
  shift 2
  {
    printf 'header = "apikey: %s"\n' "$apikey"
    if [ -n "$bearer" ]; then printf 'header = "Authorization: Bearer %s"\n' "$bearer"; fi
  } | curl -s -K - "$@"
}

code=$(http "$ANON_KEY" "" -o /dev/null -w '%{http_code}' "$REST_URL/")
[ "$code" = "200" ] || { echo "FAIL  PostgREST not reachable at $REST_URL (HTTP $code) - run 'npx supabase start'"; exit 2; }

mint_jwt() { # $1 = claims json (exp added), $2 = signing secret (passed through the environment, not argv)
  JWT_SIGNING_SECRET="$2" python3 -I - "$1" <<'PY'
import base64, hashlib, hmac, json, os, sys, time
def b64(b): return base64.urlsafe_b64encode(b).rstrip(b"=").decode()
claims = json.loads(sys.argv[1]); claims.setdefault("exp", int(time.time()) + 600)
head = b64(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(",", ":")).encode())
body = b64(json.dumps(claims, separators=(",", ":")).encode())
sig = hmac.new(os.environ["JWT_SIGNING_SECRET"].encode(), f"{head}.{body}".encode(), hashlib.sha256).digest()
print(f"{head}.{body}.{b64(sig)}")
PY
}
jget() { python3 -I -c 'import json,sys
try:
    d=json.load(open(sys.argv[1]))
    for k in sys.argv[2].split("."):
        d=d[k] if isinstance(d,dict) else None
    print("" if d is None else d)
except Exception:
    print("")' "$1" "$2"; }

signup() { # $1 = email -> prints "<id> <token>" (either may be empty)
  http "$ANON_KEY" "" -X POST "$AUTH_URL/signup" -H "Content-Type: application/json" \
    -d "{\"email\":\"$1\",\"password\":\"CorrectHorse123\"}" > "$WORK/signup.json"
  echo "$(jget "$WORK/signup.json" user.id) $(jget "$WORK/signup.json" access_token)"
}

echo "== Setting up two real users through GoTrue =="
R=$(( RANDOM * RANDOM ))
read -r U1 T1 <<<"$(signup "u1-$R@postgrest-acceptance.invalid")"
read -r U2 T2 <<<"$(signup "u2-$R@postgrest-acceptance.invalid")"
if [ -z "$U1" ] || [ -z "$T1" ] || [ -z "$U2" ] || [ -z "$T2" ]; then
  echo "FAIL  could not sign up test users (is email confirmation disabled locally?)"
  echo "      GoTrue answered: $(jget "$WORK/signup.json" msg)$(jget "$WORK/signup.json" error_description)"
  exit 2
fi
echo "user1=$U1 user2=$U2"

A1=$(q "insert into public.accounts(user_id,type,name,currency,balance_minor) values ('$U1','bank','PG Bank 1','INR',$START_BALANCE) returning id")
A2=$(q "insert into public.accounts(user_id,type,name,currency,balance_minor) values ('$U2','bank','PG Bank 2','INR',$START_BALANCE) returning id")
C1=$(q "insert into public.categories(user_id,name) values ('$U1','PG Cat 1') returning id")
C2=$(q "insert into public.categories(user_id,name) values ('$U2','PG Cat 2') returning id")
cand() { q "insert into public.gmail_financial_candidates(user_id,gmail_message_id,sender,parser_version,candidate_type,direction,confidence_score) values ('$1','pg-' || gen_random_uuid(),'bank@example.invalid','test@1','transaction','expense',0.9) returning id"; }

# rpc <label> <bearer-or-empty> <apikey> <p_user_id> <candidate> <account> <category>  -> sets HTTP, writes $WORK/body.json
rpc() {
  local bearer="$2" apikey="$3" body
  body=$(printf '{"p_user_id":"%s","p_candidate_id":"%s","p_account_id":"%s","p_category_id":"%s","p_amount_minor":%s,"p_occurred_at":"2026-12-11T00:00:00+05:30"}' "$4" "$5" "$6" "$7" "$AMOUNT")
  HTTP=$(http "$apikey" "$bearer" -o "$WORK/body.json" -w '%{http_code}' -X POST "$REST_URL/rpc/accept_gmail_candidate_atomic" -H "Content-Type: application/json" -d "$body")
}
state() { q "select review_status || '|' || coalesce(created_transaction_id::text,'') from public.gmail_financial_candidates where id = '$1'"; }
txns()  { q "select count(*) from public.transactions where user_id = '$1'"; }
bal()   { q "select balance_minor from public.accounts where id = '$1'"; }

echo ""
echo "== 1. anon credential =="
K=$(cand "$U1")
rpc t1 "" "$ANON_KEY" "$U1" "$K" "$A1" "$C1"
case "$HTTP" in 401|403) pass "anon key is refused (HTTP $HTTP)";; *) fail "anon key was not refused (HTTP $HTTP)";; esac
check "anon error is 42501 permission denied for the function" "42501" "$(jget "$WORK/body.json" code)"
check "anon call wrote nothing" "pending|" "$(state "$K")"

echo ""
echo "== 2. authenticated user, own identity =="
K1=$(cand "$U1"); B0=$(bal "$A1")
rpc t2 "$T1" "$ANON_KEY" "$U1" "$K1" "$A1" "$C1"
check "own candidate accepted over PostgREST (HTTP)" "200" "$HTTP"
TX=$(jget "$WORK/body.json" transaction.id)
check "response carries the created transaction and the accepted candidate" "accepted" "$(jget "$WORK/body.json" candidate.review_status)"
check "candidate is linked to that transaction in the database" "accepted|$TX" "$(state "$K1")"
check "balance moved by exactly the amount (integer minor units)" "$((B0 - AMOUNT))" "$(bal "$A1")"
rpc t3 "$T1" "$ANON_KEY" "$U1" "$K1" "$A1" "$C1"
check "replay over PostgREST (HTTP)" "200" "$HTTP"
check "replay returns the same transaction" "$TX" "$(jget "$WORK/body.json" transaction.id)"
check "replay moved no money" "$((B0 - AMOUNT))" "$(bal "$A1")"

echo ""
echo "== 3. authenticated user attempting ANOTHER user's identity =="
K2=$(cand "$U2"); T2N=$(txns "$U2"); B2=$(bal "$A2")
rpc t4 "$T1" "$ANON_KEY" "$U2" "$K2" "$A2" "$C2"
check "user 1's token cannot act as user 2 (HTTP)" "403" "$HTTP"
check "error is not_authorized" "not_authorized" "$(jget "$WORK/body.json" message)"
check "SQLSTATE is 42501" "42501" "$(jget "$WORK/body.json" code)"
check "user 2's candidate is untouched" "pending|" "$(state "$K2")"
check "no transaction was created for user 2" "$T2N" "$(txns "$U2")"
check "user 2's balance is untouched" "$B2" "$(bal "$A2")"
rpc t5 "$T1" "$ANON_KEY" "$U1" "$K2" "$A1" "$C1"
check "own id + someone else's candidate is not_found" "not_found" "$(jget "$WORK/body.json" message)"
check "...and user 2's candidate is still untouched" "pending|" "$(state "$K2")"

echo ""
echo "== 4. service_role credential (intended server-side path) =="
K3=$(cand "$U1"); B0=$(bal "$A1")
rpc t6 "$SERVICE_KEY" "$SERVICE_KEY" "$U1" "$K3" "$A1" "$C1"
check "service-role call accepts the owner's candidate (HTTP)" "200" "$HTTP"
TX3=$(jget "$WORK/body.json" transaction.id)
check "candidate linked to the created transaction" "accepted|$TX3" "$(state "$K3")"
check "balance moved exactly once" "$((B0 - AMOUNT))" "$(bal "$A1")"
rpc t7 "$SERVICE_KEY" "$SERVICE_KEY" "$U1" "$K2" "$A1" "$C1"
check "service-role with the wrong owner id is not_found (ownership still enforced)" "not_found" "$(jget "$WORK/body.json" message)"
check "...and user 2's candidate is still untouched" "pending|" "$(state "$K2")"
rpc t8 "$SERVICE_KEY" "$SERVICE_KEY" "$U2" "$K2" "$A1" "$C2"
check "service-role with a foreign account is refused by create_transaction" "account_not_eligible" "$(jget "$WORK/body.json" message)"
check "...candidate stays pending (atomic rollback)" "pending|" "$(state "$K2")"
check "...and no transaction was created for user 2" "$T2N" "$(txns "$U2")"

echo ""
echo "== 5. malformed / forged authenticated contexts =="
NOSUB=$(mint_jwt '{"role":"authenticated","aud":"authenticated","iss":"supabase-demo"}' "$JWT_SECRET")
K4=$(cand "$U2"); T2N=$(txns "$U2"); B2=$(bal "$A2")
rpc t9 "$NOSUB" "$ANON_KEY" "$U2" "$K4" "$A2" "$C2"
check "a validly signed authenticated token with NO sub is rejected (HTTP)" "403" "$HTTP"
check "...as not_authorized" "not_authorized" "$(jget "$WORK/body.json" message)"
check "...and nothing was written for the victim" "pending|" "$(state "$K4")"
check "...no transaction for the victim" "$T2N" "$(txns "$U2")"
EMPTYSUB=$(mint_jwt '{"role":"authenticated","aud":"authenticated","iss":"supabase-demo","sub":""}' "$JWT_SECRET")
rpc t10 "$EMPTYSUB" "$ANON_KEY" "$U2" "$K4" "$A2" "$C2"
check "a token with an empty sub is rejected as not_authorized" "not_authorized" "$(jget "$WORK/body.json" message)"
# Deliberately wrong signing secret (a placeholder, not a credential): the gateway must refuse it.
FORGED=$(mint_jwt '{"role":"service_role","iss":"supabase-demo"}' "not-the-real-secret-not-the-real-secret")
rpc t11 "$FORGED" "$ANON_KEY" "$U2" "$K4" "$A2" "$C2"
check "a service_role token signed with the WRONG secret is rejected by PostgREST (HTTP)" "401" "$HTTP"
check "...and nothing was written" "pending|" "$(state "$K4")"

echo ""
echo "== 5b. validly signed tokens naming a database role PostgREST may not assume =="
for forged_role in postgres supabase_admin authenticator nosuchrole; do
  TOK=$(mint_jwt "{\"role\":\"$forged_role\",\"aud\":\"authenticated\",\"iss\":\"supabase-demo\",\"sub\":\"$U2\"}" "$JWT_SECRET")
  KX=$(cand "$U2"); TXN_BEFORE=$(txns "$U2"); BAL_BEFORE=$(bal "$A2")
  rpc tf "$TOK" "$ANON_KEY" "$U2" "$KX" "$A2" "$C2"
  case "$HTTP" in 401|403) pass "a token naming role=$forged_role is refused (HTTP $HTTP)";; *) fail "a token naming role=$forged_role was not refused (HTTP $HTTP)";; esac
  check "...and nothing was written (candidate, transaction count, balance)" "pending|:$TXN_BEFORE:$BAL_BEFORE" "$(state "$KX"):$(txns "$U2"):$(bal "$A2")"
done
unset TOK

if [ -n "$SECRET_KEY" ]; then
  echo ""
  echo "== 6. new-style secret API key =="
  K5=$(cand "$U1"); B0=$(bal "$A1")
  rpc t12 "" "$SECRET_KEY" "$U1" "$K5" "$A1" "$C1"
  check "sb_secret_ key behaves as service_role (HTTP)" "200" "$HTTP"
  check "...and moved the balance exactly once" "$((B0 - AMOUNT))" "$(bal "$A1")"
else
  echo ""
  echo "== 6. new-style secret API key: SKIPPED (the local stack did not provide SECRET_KEY) =="
fi

echo ""
echo "== Summary: $PASS passed, $FAIL failed =="
[ "$FAIL" -eq 0 ]
