#!/usr/bin/env bash
# Phase 4 legacy Loans direct-write lockdown suite -- LOCAL database only.
#
# Usage:
#   DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres \
#     ./supabase/tests/loans_direct_write_lockdown.sh
#
# One transaction: fixtures + snapshot -> lockdown migration -> assertions
# (including the documented rollback restoration) -> ROLLBACK. Nothing
# persists, including the migration itself.
set -euo pipefail

DB_URL="${DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
DIR="$(cd "$(dirname "$0")" && pwd)"

{
  echo "begin;"
  cat "$DIR/loans_direct_write_lockdown_before.sql"
  # Cumulative branch state: H2 wrapper, H3 guard, then the lockdown.
  cat "$DIR/../migrations/20261216000001_mcp_confirmation_human_only.sql"
  cat "$DIR/../migrations/20261216000002_contain_legacy_loan_commands.sql"
  cat "$DIR/../migrations/20261217000001_lockdown_legacy_loans_direct_writes.sql"
  cat "$DIR/loans_direct_write_lockdown_after.sql"
  echo "rollback;"
} | psql "$DB_URL" -v ON_ERROR_STOP=1
