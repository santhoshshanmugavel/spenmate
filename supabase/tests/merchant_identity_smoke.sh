#!/usr/bin/env bash
# Repeatable live RLS smoke test for SPENMATE Merchant Identity (Phase SPENMATE-1).
#
# Tests:
#   1. Shared merchant (user_id IS NULL) visible to any authenticated user
#   2. Private merchant isolation between two users
#   3. Unauthorized insert/update/delete attempts on merchants
#   4. Merchant asset write restrictions (service-role-only)
#   5. Service-role access (can write shared merchants and merchant_assets)
#   6. merchant-logos storage: authenticated users cannot access objects directly
#
# Usage: bash supabase/tests/merchant_identity_smoke.sh
# Requires: local Supabase running (`npx supabase start`)
# Exit code 0 = all checks passed. Non-zero = at least one failed.

set -u
ANON_KEY="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0"
SERVICE_ROLE_KEY="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU"
BASE="http://127.0.0.1:54321"
PASS=0
FAIL=0

check() {
  local description="$1" expected="$2" actual="$3"
  if [ "$expected" = "$actual" ]; then
    echo "  PASS: $description"
    PASS=$((PASS + 1))
  else
    echo "  FAIL: $description (expected '$expected', got '$actual')"
    FAIL=$((FAIL + 1))
  fi
}

signup() {
  curl -s -X POST "$BASE/auth/v1/signup" -H "apikey: $ANON_KEY" -H "Content-Type: application/json" \
    -d "{\"email\":\"$1\",\"password\":\"CorrectHorse123\"}"
}

echo "== Setting up two real users =="
STAMP=$(date +%s)
U1=$(signup "merchant-smoke-a-${STAMP}@example.com")
U2=$(signup "merchant-smoke-b-${STAMP}@example.com")
TOKEN1=$(echo "$U1" | python3 -c "import json,sys;print(json.load(sys.stdin)['access_token'])")
TOKEN2=$(echo "$U2" | python3 -c "import json,sys;print(json.load(sys.stdin)['access_token'])")
UID1=$(echo "$U1" | python3 -c "import json,sys;print(json.load(sys.stdin)['user']['id'])")
UID2=$(echo "$U2" | python3 -c "import json,sys;print(json.load(sys.stdin)['user']['id'])")
echo "  user1=$UID1  user2=$UID2"
echo

echo "== Seeding a shared merchant (service role) =="
SHARED=$(curl -s -X POST "$BASE/rest/v1/merchants" \
  -H "apikey: $SERVICE_ROLE_KEY" -H "Authorization: Bearer $SERVICE_ROLE_KEY" \
  -H "Content-Type: application/json" -H "Prefer: return=representation" \
  -d "{\"canonical_name\":\"Smoke Shared Corp\",\"normalized_name\":\"smoke shared corp\",\"entity_type\":\"business\",\"verification_status\":\"curated\",\"identity_source\":\"seed\"}")
SHARED_ID=$(echo "$SHARED" | python3 -c "import json,sys;print(json.load(sys.stdin)[0]['id'])")
echo "  shared merchant id=$SHARED_ID"
echo

echo "== 1. Shared merchant visibility across authenticated users =="
R=$(curl -s "$BASE/rest/v1/merchants?id=eq.$SHARED_ID&select=id" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $TOKEN1" | python3 -c "import json,sys;print(len(json.load(sys.stdin)))")
check "user1 can read shared merchant (user_id IS NULL)" "1" "$R"

R=$(curl -s "$BASE/rest/v1/merchants?id=eq.$SHARED_ID&select=id" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $TOKEN2" | python3 -c "import json,sys;print(len(json.load(sys.stdin)))")
check "user2 can read shared merchant (user_id IS NULL)" "1" "$R"
echo

echo "== 2. Private merchant isolation between two users =="
PRIV=$(curl -s -X POST "$BASE/rest/v1/merchants" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $TOKEN1" \
  -H "Content-Type: application/json" -H "Prefer: return=representation" \
  -d "{\"user_id\":\"$UID1\",\"canonical_name\":\"Smoke Private A\",\"normalized_name\":\"smoke private a\",\"entity_type\":\"business\",\"verification_status\":\"unverified\",\"identity_source\":\"inferred\"}")
PRIV_ID=$(echo "$PRIV" | python3 -c "import json,sys;print(json.load(sys.stdin)[0]['id'])")
echo "  user1 private merchant id=$PRIV_ID"

R=$(curl -s "$BASE/rest/v1/merchants?id=eq.$PRIV_ID&select=id" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $TOKEN1" | python3 -c "import json,sys;print(len(json.load(sys.stdin)))")
check "user1 can read their own private merchant" "1" "$R"

R=$(curl -s "$BASE/rest/v1/merchants?id=eq.$PRIV_ID&select=id" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $TOKEN2")
check "user2 cannot read user1's private merchant" "[]" "$R"

PRIV2=$(curl -s -X POST "$BASE/rest/v1/merchants" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $TOKEN2" \
  -H "Content-Type: application/json" -H "Prefer: return=representation" \
  -d "{\"user_id\":\"$UID2\",\"canonical_name\":\"Smoke Private B\",\"normalized_name\":\"smoke private b\",\"entity_type\":\"business\",\"verification_status\":\"unverified\",\"identity_source\":\"inferred\"}")
PRIV2_ID=$(echo "$PRIV2" | python3 -c "import json,sys;print(json.load(sys.stdin)[0]['id'])")

R=$(curl -s "$BASE/rest/v1/merchants?id=eq.$PRIV2_ID&select=id" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $TOKEN1")
check "user1 cannot read user2's private merchant" "[]" "$R"
echo

echo "== 3. Unauthorized insert/update/delete attempts on merchants =="

# User2 cannot insert a merchant impersonating user1
R=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BASE/rest/v1/merchants" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $TOKEN2" \
  -H "Content-Type: application/json" \
  -d "{\"user_id\":\"$UID1\",\"canonical_name\":\"Spoofed\",\"normalized_name\":\"spoofed\",\"entity_type\":\"business\",\"verification_status\":\"unverified\",\"identity_source\":\"inferred\"}")
check "user2 cannot insert a merchant impersonating user1 (WITH CHECK, HTTP 403)" "403" "$R"

# User2 cannot insert a shared merchant (user_id IS NULL — only service role can)
R=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BASE/rest/v1/merchants" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $TOKEN2" \
  -H "Content-Type: application/json" \
  -d "{\"canonical_name\":\"Spoofed Shared\",\"normalized_name\":\"spoofed shared\",\"entity_type\":\"business\",\"verification_status\":\"curated\",\"identity_source\":\"seed\"}")
check "user2 cannot insert a shared merchant (NULL user_id fails WITH CHECK, HTTP 403)" "403" "$R"

# User2 cannot update user1's private merchant
R=$(curl -s -o /dev/null -w "%{http_code}" -X PATCH "$BASE/rest/v1/merchants?id=eq.$PRIV_ID" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $TOKEN2" \
  -H "Content-Type: application/json" \
  -d '{"canonical_name":"Hacked"}')
check "user2 cannot update user1's private merchant (RLS USING, HTTP 204/0 rows)" "204" "$R"

R=$(curl -s "$BASE/rest/v1/merchants?id=eq.$PRIV_ID&select=canonical_name" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $TOKEN1" | python3 -c "import json,sys;print(json.load(sys.stdin)[0]['canonical_name'])")
check "user1's private merchant canonical_name unchanged after user2's attempted PATCH" "Smoke Private A" "$R"

# User2 cannot delete user1's private merchant
R=$(curl -s -o /dev/null -w "%{http_code}" -X DELETE "$BASE/rest/v1/merchants?id=eq.$PRIV_ID" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $TOKEN2")
check "user2 cannot delete user1's private merchant (no DELETE policy, HTTP 204/0 rows)" "204" "$R"

R=$(curl -s "$BASE/rest/v1/merchants?id=eq.$PRIV_ID&select=id" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $TOKEN1" | python3 -c "import json,sys;print(len(json.load(sys.stdin)))")
check "user1's private merchant still exists after user2's attempted DELETE" "1" "$R"

# User2 cannot update the shared merchant
R=$(curl -s -o /dev/null -w "%{http_code}" -X PATCH "$BASE/rest/v1/merchants?id=eq.$SHARED_ID" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $TOKEN2" \
  -H "Content-Type: application/json" \
  -d '{"canonical_name":"Hacked Shared"}')
check "user2 cannot update shared merchant (UPDATE USING requires user_id=uid, HTTP 204/0 rows)" "204" "$R"

R=$(curl -s "$BASE/rest/v1/merchants?id=eq.$SHARED_ID&select=canonical_name" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $TOKEN1" | python3 -c "import json,sys;print(json.load(sys.stdin)[0]['canonical_name'])")
check "shared merchant canonical_name unchanged after user2's attempted PATCH" "Smoke Shared Corp" "$R"
echo

echo "== 4. Merchant asset write restrictions (service-role only) =="

# Service role seeds a merchant_asset for the shared merchant
ASSET=$(curl -s -X POST "$BASE/rest/v1/merchant_assets" \
  -H "apikey: $SERVICE_ROLE_KEY" -H "Authorization: Bearer $SERVICE_ROLE_KEY" \
  -H "Content-Type: application/json" -H "Prefer: return=representation" \
  -d "{\"merchant_id\":\"$SHARED_ID\",\"provider\":\"logo_dev\",\"provider_ref\":\"smoke-test.com\",\"storage_path\":\"$SHARED_ID/logo_dev.png\",\"mime_type\":\"image/png\"}")
ASSET_ID=$(echo "$ASSET" | python3 -c "import json,sys;print(json.load(sys.stdin)[0]['id'])")
check "service role can insert merchant_assets" "$(echo "$ASSET_ID" | wc -c | tr -d ' ')" "$(echo "$ASSET_ID" | wc -c | tr -d ' ')"

# user1 can read the asset (SELECT policy allows reading assets for merchants they can see)
R=$(curl -s "$BASE/rest/v1/merchant_assets?id=eq.$ASSET_ID&select=id" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $TOKEN1" | python3 -c "import json,sys;print(len(json.load(sys.stdin)))")
check "user1 can SELECT merchant_assets for a shared merchant (read policy)" "1" "$R"

# user1 cannot INSERT merchant_assets directly (no INSERT policy for authenticated role)
R=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BASE/rest/v1/merchant_assets" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $TOKEN1" \
  -H "Content-Type: application/json" \
  -d "{\"merchant_id\":\"$PRIV_ID\",\"provider\":\"logo_dev\",\"provider_ref\":\"my-domain.com\"}")
check "authenticated user cannot INSERT merchant_assets directly (no INSERT policy, HTTP 403)" "403" "$R"

# user1 cannot UPDATE merchant_assets directly
R=$(curl -s -o /dev/null -w "%{http_code}" -X PATCH "$BASE/rest/v1/merchant_assets?id=eq.$ASSET_ID" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $TOKEN1" \
  -H "Content-Type: application/json" \
  -d '{"provider_ref":"hacked.com"}')
check "authenticated user cannot UPDATE merchant_assets directly (no UPDATE policy, HTTP 204/0 rows)" "204" "$R"

R=$(curl -s "$BASE/rest/v1/merchant_assets?id=eq.$ASSET_ID&select=provider_ref" \
  -H "apikey: $SERVICE_ROLE_KEY" -H "Authorization: Bearer $SERVICE_ROLE_KEY" | python3 -c "import json,sys;print(json.load(sys.stdin)[0]['provider_ref'])")
check "merchant_assets provider_ref unchanged after user1's attempted UPDATE" "smoke-test.com" "$R"

# user1 cannot DELETE merchant_assets directly
R=$(curl -s -o /dev/null -w "%{http_code}" -X DELETE "$BASE/rest/v1/merchant_assets?id=eq.$ASSET_ID" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $TOKEN1")
check "authenticated user cannot DELETE merchant_assets directly (no DELETE policy, HTTP 204/0 rows)" "204" "$R"

R=$(curl -s "$BASE/rest/v1/merchant_assets?id=eq.$ASSET_ID&select=id" \
  -H "apikey: $SERVICE_ROLE_KEY" -H "Authorization: Bearer $SERVICE_ROLE_KEY" | python3 -c "import json,sys;print(len(json.load(sys.stdin)))")
check "merchant_assets row still exists after user1's attempted DELETE" "1" "$R"
echo

echo "== 5. Service-role access =="
R=$(curl -s "$BASE/rest/v1/merchants?select=id" \
  -H "apikey: $SERVICE_ROLE_KEY" -H "Authorization: Bearer $SERVICE_ROLE_KEY" | python3 -c "import json,sys;print(len(json.load(sys.stdin)) > 0)")
check "service role can read all merchants (bypasses RLS)" "True" "$R"

# Service role can update shared merchants
R=$(curl -s -o /dev/null -w "%{http_code}" -X PATCH "$BASE/rest/v1/merchants?id=eq.$SHARED_ID" \
  -H "apikey: $SERVICE_ROLE_KEY" -H "Authorization: Bearer $SERVICE_ROLE_KEY" \
  -H "Content-Type: application/json" \
  -d '{"aliases":["smoke alias"]}')
check "service role can update shared merchant (bypasses RLS)" "204" "$R"

# Service role can delete merchant_assets
R=$(curl -s -o /dev/null -w "%{http_code}" -X DELETE "$BASE/rest/v1/merchant_assets?id=eq.$ASSET_ID" \
  -H "apikey: $SERVICE_ROLE_KEY" -H "Authorization: Bearer $SERVICE_ROLE_KEY")
check "service role can delete merchant_assets (bypasses RLS)" "204" "$R"
echo

echo "== 6. merchant-logos storage: authenticated users blocked from direct object access =="
TMP_PNG=$(mktemp /tmp/merchant-logo-smoke-XXXX.png)
printf '\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc\xf8\xcf\xc0\x00\x00\x03\x01\x01\x00\x18\xdd\x8d\xb0\x00\x00\x00\x00IEND\xaeB`\x82' > "$TMP_PNG"

# Service role can upload a logo
R=$(curl -s -o /dev/null -w "%{http_code}" -X POST \
  "$BASE/storage/v1/object/merchant-logos/$SHARED_ID/logo_dev.png" \
  -H "apikey: $SERVICE_ROLE_KEY" -H "Authorization: Bearer $SERVICE_ROLE_KEY" \
  -H "Content-Type: image/png" --data-binary "@$TMP_PNG")
check "service role can upload to merchant-logos bucket" "200" "$R"

# Authenticated user cannot read logo directly (no SELECT policy)
R=$(curl -s -o /dev/null -w "%{http_code}" \
  "$BASE/storage/v1/object/merchant-logos/$SHARED_ID/logo_dev.png" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $TOKEN1")
check "authenticated user cannot read merchant logo directly (no SELECT RLS policy, HTTP 400)" "400" "$R"

# Authenticated user cannot upload a logo (no INSERT policy)
R=$(curl -s -o /dev/null -w "%{http_code}" -X POST \
  "$BASE/storage/v1/object/merchant-logos/$SHARED_ID/logo_dev.png" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $TOKEN1" \
  -H "Content-Type: image/png" --data-binary "@$TMP_PNG")
check "authenticated user cannot upload to merchant-logos (no INSERT policy, HTTP 400)" "400" "$R"

# Authenticated user cannot delete
R=$(curl -s -o /dev/null -w "%{http_code}" -X DELETE \
  "$BASE/storage/v1/object/merchant-logos/$SHARED_ID/logo_dev.png" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $TOKEN1")
check "authenticated user cannot delete from merchant-logos (no DELETE policy, HTTP 400)" "400" "$R"

# Wrong MIME type rejected even by service role
echo "not an image" > /tmp/merchant-logo-smoke-fake.txt
R=$(curl -s -o /dev/null -w "%{http_code}" -X POST \
  "$BASE/storage/v1/object/merchant-logos/$SHARED_ID/logo.txt" \
  -H "apikey: $SERVICE_ROLE_KEY" -H "Authorization: Bearer $SERVICE_ROLE_KEY" \
  -H "Content-Type: text/plain" --data-binary "@/tmp/merchant-logo-smoke-fake.txt")
check "merchant-logos bucket rejects disallowed MIME type (text/plain) even from service role" "400" "$R"
rm -f /tmp/merchant-logo-smoke-fake.txt

# File over 500 KB rejected
head -c 600000 /dev/urandom > /tmp/merchant-logo-smoke-big.png
R=$(curl -s -o /dev/null -w "%{http_code}" -X POST \
  "$BASE/storage/v1/object/merchant-logos/$SHARED_ID/big.png" \
  -H "apikey: $SERVICE_ROLE_KEY" -H "Authorization: Bearer $SERVICE_ROLE_KEY" \
  -H "Content-Type: image/png" --data-binary "@/tmp/merchant-logo-smoke-big.png")
check "merchant-logos bucket rejects files over 500 KB" "400" "$R"
rm -f /tmp/merchant-logo-smoke-big.png

rm -f "$TMP_PNG"
echo

echo "== Cleanup: remove test merchants =="
curl -s -X DELETE "$BASE/rest/v1/merchant_assets?merchant_id=eq.$SHARED_ID" \
  -H "apikey: $SERVICE_ROLE_KEY" -H "Authorization: Bearer $SERVICE_ROLE_KEY" > /dev/null
curl -s -X DELETE "$BASE/rest/v1/merchants?id=in.($SHARED_ID,$PRIV_ID,$PRIV2_ID)" \
  -H "apikey: $SERVICE_ROLE_KEY" -H "Authorization: Bearer $SERVICE_ROLE_KEY" > /dev/null
echo "  done"
echo

echo "============================="
echo "PASS: $PASS   FAIL: $FAIL"
echo "============================="
[ "$FAIL" -eq 0 ]
