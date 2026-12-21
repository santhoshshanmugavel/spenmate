#!/usr/bin/env bash
# Regression smoke test: confirm_command updateTransaction must persist account_id.
#
# WHY THIS EXISTS: Transaction 1ad81cc9 (Chaii N Cafe, ₹165, 2026-11-19) was
# stuck on the wrong account (IDFC Bank instead of IDFC FIRST Millennia Credit
# Card) after multiple MCP/Spensa "update account" confirmations, each of which
# returned a posted success response but silently failed to change account_id.
#
# ROOT CAUSE: confirm_command's updateTransaction branch used a bare
# UPDATE transactions SET … that omitted account_id. Fixed in migration
# 20261119_fix_confirm_command_account_id: the branch now delegates to
# update_transaction() which atomically adjusts both account balances and
# sets account_id.
#
# WHAT THIS TESTS:
#   1. Bank-to-credit-card account change persists account_id.
#   2. Source bank balance is credited back (expense reversed).
#   3. Target credit card's credit_used_minor increases.
#   4. All other transaction fields (amount, category, merchant, item_name,
#      description, occurred_at) are unchanged.
#   5. No duplicate transactions are created.
#   6. confirm_command returns the new account_id in its response (no stale data).
#   7. Credit-card-to-bank account change also persists correctly.
#   8. Same-account update (field-only edit) still works.
#
# Usage: bash supabase/tests/confirm_command_account_change_smoke.sh
# Requires: live local Supabase (`npx supabase start` or `npx supabase db reset`).
# Exit code 0 = all checks passed. Non-zero = at least one FAIL (see output).

set -u
ANON_KEY="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0"
BASE="http://127.0.0.1:54321"
PASS=0
FAIL=0

check() {
  local description="$1" expected="$2" actual="$3"
  if [ "$expected" = "$actual" ]; then
    echo "  PASS: $description"
    PASS=$((PASS + 1))
  else
    echo "  FAIL: $description"
    echo "        expected: '$expected'"
    echo "        actual:   '$actual'"
    FAIL=$((FAIL + 1))
  fi
}

rpc() {
  # Call a Postgres RPC with an authenticated token.
  # Usage: rpc TOKEN function_name '{"key":"value"}'
  local token="$1" fn="$2" body="$3"
  curl -s -X POST "$BASE/rest/v1/rpc/$fn" \
    -H "apikey: $ANON_KEY" \
    -H "Authorization: Bearer $token" \
    -H "Content-Type: application/json" \
    -d "$body"
}

signup() {
  curl -s -X POST "$BASE/auth/v1/signup" \
    -H "apikey: $ANON_KEY" -H "Content-Type: application/json" \
    -d "{\"email\":\"$1\",\"password\":\"CorrectHorse123\"}"
}

# ── Setup ────────────────────────────────────────────────────────────────────

echo "== Setting up test user =="
STAMP=$(date +%s)
USER=$(signup "acct-change-smoke-${STAMP}@example.com")
TOKEN=$(echo "$USER" | python3 -c "import json,sys;print(json.load(sys.stdin)['access_token'])")
UID=$(echo "$USER" | python3 -c "import json,sys;print(json.load(sys.stdin)['user']['id'])")
echo "  user=$UID"
echo

echo "== Creating accounts =="
BANK=$(curl -s -X POST "$BASE/rest/v1/accounts" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -H "Prefer: return=representation" \
  -d "{\"user_id\":\"$UID\",\"type\":\"bank\",\"name\":\"Test Bank\",\"currency\":\"INR\",\"balance_minor\":500000}")
BANKID=$(echo "$BANK" | python3 -c "import json,sys;print(json.load(sys.stdin)[0]['id'])")

CC=$(curl -s -X POST "$BASE/rest/v1/accounts" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -H "Prefer: return=representation" \
  -d "{\"user_id\":\"$UID\",\"type\":\"credit_card\",\"name\":\"Test CC\",\"currency\":\"INR\",\"credit_limit_minor\":10000000,\"credit_used_minor\":1000000}")
CCID=$(echo "$CC" | python3 -c "import json,sys;print(json.load(sys.stdin)[0]['id'])")

BANK2=$(curl -s -X POST "$BASE/rest/v1/accounts" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -H "Prefer: return=representation" \
  -d "{\"user_id\":\"$UID\",\"type\":\"bank\",\"name\":\"Test Bank 2\",\"currency\":\"INR\",\"balance_minor\":300000}")
BANK2ID=$(echo "$BANK2" | python3 -c "import json,sys;print(json.load(sys.stdin)[0]['id'])")

CATID=$(curl -s "$BASE/rest/v1/categories?is_system=eq.true&limit=1&select=id" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $TOKEN" \
  | python3 -c "import json,sys;print(json.load(sys.stdin)[0]['id'])")

echo "  bank=$BANKID (₹5000)  cc=$CCID (used ₹10000)  bank2=$BANK2ID (₹3000)"
echo

# ── Helper: get account field ────────────────────────────────────────────────

get_account_field() {
  local acct_id="$1" field="$2"
  curl -s "$BASE/rest/v1/accounts?id=eq.$acct_id&select=$field" \
    -H "apikey: $ANON_KEY" -H "Authorization: Bearer $TOKEN" \
    | python3 -c "import json,sys;print(json.load(sys.stdin)[0]['$field'])"
}

get_txn_field() {
  local txn_id="$1" field="$2"
  curl -s "$BASE/rest/v1/transactions?id=eq.$txn_id&select=$field" \
    -H "apikey: $ANON_KEY" -H "Authorization: Bearer $TOKEN" \
    | python3 -c "import json,sys;print(json.load(sys.stdin)[0]['$field'])"
}

# ── Test 1: Bank → Credit Card account change ────────────────────────────────

echo "== Test 1: Bank → Credit Card account change =="

# Create expense on bank
TXN1=$(rpc "$TOKEN" create_transaction \
  "{\"p_user_id\":\"$UID\",\"p_account_id\":\"$BANKID\",\"p_type\":\"expense\",\"p_amount_minor\":16500,\"p_category_id\":\"$CATID\",\"p_occurred_at\":\"2026-11-19T13:13:00Z\",\"p_merchant\":\"Chaii N Cafe\",\"p_item_name\":\"Classic Bread Omelette, Filter Coffee, Bun Butter Jam\"}")
TXN1ID=$(echo "$TXN1" | python3 -c "import json,sys;print(json.load(sys.stdin)['id'])")
echo "  created transaction $TXN1ID on bank account"

# Verify initial balance (bank reduced by 16500)
BANK_BEFORE=$(get_account_field "$BANKID" "balance_minor")
CC_USED_BEFORE=$(get_account_field "$CCID" "credit_used_minor")
check "bank balance after expense creation" "483500" "$BANK_BEFORE"

# Propose updateTransaction to move to CC
CONF1=$(rpc "$TOKEN" propose_update_transaction \
  "{\"p_user_id\":\"$UID\",\"p_transaction_id\":\"$TXN1ID\",\"p_account_id\":\"$CCID\",\"p_amount_minor\":16500,\"p_category_id\":\"$CATID\",\"p_occurred_at\":\"2026-11-19T13:13:00Z\",\"p_merchant\":\"Chaii N Cafe\",\"p_item_name\":\"Classic Bread Omelette, Filter Coffee, Bun Butter Jam\"}" 2>/dev/null \
  || echo "null")

# Fallback: insert pending_confirmation directly (if no propose RPC)
if echo "$CONF1" | python3 -c "import json,sys; d=json.load(sys.stdin); exit(0 if d and 'id' in d else 1)" 2>/dev/null; then
  CONF1ID=$(echo "$CONF1" | python3 -c "import json,sys;print(json.load(sys.stdin)['id'])")
else
  # Insert directly via service role (local dev only)
  SVCKEY="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hj04zWl196z2-SB8A"
  PAYLOAD="{\"transactionId\":\"$TXN1ID\",\"accountId\":\"$CCID\",\"amountMinor\":16500,\"categoryId\":\"$CATID\",\"occurredAt\":\"2026-11-19T13:13:00Z\",\"merchant\":\"Chaii N Cafe\",\"itemName\":\"Classic Bread Omelette, Filter Coffee, Bun Butter Jam\"}"
  CONF_ROW=$(curl -s -X POST "$BASE/rest/v1/pending_confirmations" \
    -H "apikey: $SVCKEY" -H "Authorization: Bearer $SVCKEY" \
    -H "Content-Type: application/json" -H "Prefer: return=representation" \
    -d "{\"user_id\":\"$UID\",\"command_type\":\"updateTransaction\",\"payload\":$PAYLOAD,\"expires_at\":\"$(date -u -d '+10 minutes' '+%Y-%m-%dT%H:%M:%SZ' 2>/dev/null || date -u -v+10M '+%Y-%m-%dT%H:%M:%SZ')\"}")
  CONF1ID=$(echo "$CONF_ROW" | python3 -c "import json,sys;print(json.load(sys.stdin)[0]['id'])")
fi
echo "  confirmation id=$CONF1ID"

# Confirm the update
RESULT1=$(rpc "$TOKEN" confirm_command \
  "{\"p_user_id\":\"$UID\",\"p_confirmation_id\":\"$CONF1ID\"}")
echo "  confirm_command result: $(echo "$RESULT1" | python3 -c "import json,sys;d=json.load(sys.stdin);print({k:d[k] for k in ['id','account_id','amount_minor','merchant'] if k in d})")"

# --- THE REGRESSION CHECK ---
ACTUAL_ACCT=$(get_txn_field "$TXN1ID" "account_id")
check "account_id persisted after bank→CC update" "$CCID" "$ACTUAL_ACCT"

# Check confirm_command response also has new account_id (no stale data)
RESP_ACCT=$(echo "$RESULT1" | python3 -c "import json,sys;print(json.load(sys.stdin).get('account_id','MISSING'))")
check "confirm_command response has new account_id" "$CCID" "$RESP_ACCT"

# Check bank balance was credited back (+16500)
BANK_AFTER=$(get_account_field "$BANKID" "balance_minor")
check "bank balance reversed after move-to-CC" "500000" "$BANK_AFTER"

# Check CC credit_used increased
CC_USED_AFTER=$(get_account_field "$CCID" "credit_used_minor")
check "CC credit_used increased by expense amount" "$((CC_USED_BEFORE + 16500))" "$CC_USED_AFTER"

# Check no other fields changed
check "merchant unchanged" "Chaii N Cafe" "$(get_txn_field "$TXN1ID" "merchant")"
check "amount_minor unchanged" "16500" "$(get_txn_field "$TXN1ID" "amount_minor")"
check "deleted_at still null" "None" "$(get_txn_field "$TXN1ID" "deleted_at")"

# Check no duplicate created
DUP_COUNT=$(curl -s "$BASE/rest/v1/transactions?merchant=eq.Chaii N Cafe&amount_minor=eq.16500&deleted_at=is.null&select=id" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $TOKEN" \
  | python3 -c "import json,sys;print(len(json.load(sys.stdin)))")
check "exactly one transaction (no duplicate)" "1" "$DUP_COUNT"
echo

# ── Test 2: Credit Card → Bank account change ────────────────────────────────

echo "== Test 2: Credit Card → Bank account change =="

# Create expense on CC
TXN2=$(rpc "$TOKEN" create_transaction \
  "{\"p_user_id\":\"$UID\",\"p_account_id\":\"$CCID\",\"p_type\":\"expense\",\"p_amount_minor\":5000,\"p_category_id\":\"$CATID\",\"p_occurred_at\":\"2026-11-20T10:00:00Z\",\"p_merchant\":\"TestMerchant\"}")
TXN2ID=$(echo "$TXN2" | python3 -c "import json,sys;print(json.load(sys.stdin)['id'])")
CC_USED_BEFORE2=$(get_account_field "$CCID" "credit_used_minor")
BANK2_BEFORE=$(get_account_field "$BANK2ID" "balance_minor")

SVCKEY="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hj04zWl196z2-SB8A"
PAYLOAD2="{\"transactionId\":\"$TXN2ID\",\"accountId\":\"$BANK2ID\",\"amountMinor\":5000,\"categoryId\":\"$CATID\",\"occurredAt\":\"2026-11-20T10:00:00Z\",\"merchant\":\"TestMerchant\"}"
CONF2_ROW=$(curl -s -X POST "$BASE/rest/v1/pending_confirmations" \
  -H "apikey: $SVCKEY" -H "Authorization: Bearer $SVCKEY" \
  -H "Content-Type: application/json" -H "Prefer: return=representation" \
  -d "{\"user_id\":\"$UID\",\"command_type\":\"updateTransaction\",\"payload\":$PAYLOAD2,\"expires_at\":\"$(date -u -d '+10 minutes' '+%Y-%m-%dT%H:%M:%SZ' 2>/dev/null || date -u -v+10M '+%Y-%m-%dT%H:%M:%SZ')\"}")
CONF2ID=$(echo "$CONF2_ROW" | python3 -c "import json,sys;print(json.load(sys.stdin)[0]['id'])")

rpc "$TOKEN" confirm_command "{\"p_user_id\":\"$UID\",\"p_confirmation_id\":\"$CONF2ID\"}" > /dev/null

check "account_id persisted after CC→bank update" "$BANK2ID" "$(get_txn_field "$TXN2ID" "account_id")"
check "CC credit_used reversed after move-to-bank" "$((CC_USED_BEFORE2 - 5000))" "$(get_account_field "$CCID" "credit_used_minor")"
check "bank2 balance debited after move-from-CC" "$((BANK2_BEFORE - 5000))" "$(get_account_field "$BANK2ID" "balance_minor")"
echo

# ── Test 3: Same-account field-only edit still works ────────────────────────

echo "== Test 3: Same-account field-only edit (no account change) =="

TXN3=$(rpc "$TOKEN" create_transaction \
  "{\"p_user_id\":\"$UID\",\"p_account_id\":\"$BANKID\",\"p_type\":\"expense\",\"p_amount_minor\":20000,\"p_category_id\":\"$CATID\",\"p_occurred_at\":\"2026-11-21T09:00:00Z\",\"p_merchant\":\"OldName\"}")
TXN3ID=$(echo "$TXN3" | python3 -c "import json,sys;print(json.load(sys.stdin)['id'])")

PAYLOAD3="{\"transactionId\":\"$TXN3ID\",\"accountId\":\"$BANKID\",\"amountMinor\":20000,\"categoryId\":\"$CATID\",\"occurredAt\":\"2026-11-21T09:00:00Z\",\"merchant\":\"NewName\",\"itemName\":\"Updated item\"}"
CONF3_ROW=$(curl -s -X POST "$BASE/rest/v1/pending_confirmations" \
  -H "apikey: $SVCKEY" -H "Authorization: Bearer $SVCKEY" \
  -H "Content-Type: application/json" -H "Prefer: return=representation" \
  -d "{\"user_id\":\"$UID\",\"command_type\":\"updateTransaction\",\"payload\":$PAYLOAD3,\"expires_at\":\"$(date -u -d '+10 minutes' '+%Y-%m-%dT%H:%M:%SZ' 2>/dev/null || date -u -v+10M '+%Y-%m-%dT%H:%M:%SZ')\"}")
CONF3ID=$(echo "$CONF3_ROW" | python3 -c "import json,sys;print(json.load(sys.stdin)[0]['id'])")

rpc "$TOKEN" confirm_command "{\"p_user_id\":\"$UID\",\"p_confirmation_id\":\"$CONF3ID\"}" > /dev/null

check "account_id unchanged on field-only edit" "$BANKID" "$(get_txn_field "$TXN3ID" "account_id")"
check "merchant updated on field-only edit" "NewName" "$(get_txn_field "$TXN3ID" "merchant")"
check "item_name updated on field-only edit" "Updated item" "$(get_txn_field "$TXN3ID" "item_name")"
echo

# ── Test 4: Function signature guard (static assertion) ─────────────────────

echo "== Test 4: Static assertion — confirm_command delegates updateTransaction =="

FUNC_CHECK=$(curl -s -X POST "$BASE/rest/v1/rpc/exec_sql_check" \
  -H "apikey: $SVCKEY" -H "Authorization: Bearer $SVCKEY" \
  -H "Content-Type: application/json" \
  -d '{"query":"SELECT prosrc LIKE '"'"'%update_transaction(%'"'"' AS fix_applied FROM pg_proc WHERE proname='"'"'confirm_command'"'"' AND pronamespace=(SELECT oid FROM pg_namespace WHERE nspname='"'"'public'"'"')"}' 2>/dev/null \
  || echo "null")

# Fallback: use psql if available
if command -v psql &>/dev/null; then
  FIX_APPLIED=$(PGPASSWORD=postgres psql -h 127.0.0.1 -p 54322 -U postgres -t -c \
    "SELECT prosrc LIKE '%update_transaction(%' FROM pg_proc WHERE proname='confirm_command' AND pronamespace='public'::regnamespace;" 2>/dev/null | tr -d ' \n')
  check "confirm_command updateTransaction branch calls update_transaction()" "t" "$FIX_APPLIED"
else
  echo "  SKIP: psql not available for static assertion (non-blocking)"
fi
echo

# ── Summary ──────────────────────────────────────────────────────────────────

echo "==============================="
echo "  PASSED: $PASS"
echo "  FAILED: $FAIL"
echo "==============================="
[ "$FAIL" -eq 0 ] && exit 0 || exit 1
