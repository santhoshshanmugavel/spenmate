#!/usr/bin/env bash
# delete_own_account authorization suite -- LOCAL database only.
#
# Usage:
#   DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres \
#     ./supabase/tests/delete_own_account_auth.sh
#
# Applies the hardening migration and the assertions in ONE transaction and
# rolls everything back: no schema, grant or fixture persists.
set -euo pipefail

DB_URL="${DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
DIR="$(cd "$(dirname "$0")" && pwd)"

{
  echo "begin;"
  cat "$DIR/../migrations/20261217000002_harden_delete_own_account_authorization.sql"
  cat "$DIR/delete_own_account_auth.sql"
  echo "rollback;"
} | psql "$DB_URL" -v ON_ERROR_STOP=1
