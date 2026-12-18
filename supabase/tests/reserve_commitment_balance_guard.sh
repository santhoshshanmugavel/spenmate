#!/usr/bin/env bash
# Smart Save balance-guard regression suite -- LOCAL database only.
#
# Usage:
#   DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres \
#     ./supabase/tests/reserve_commitment_balance_guard.sh
#
# Runs the assertions twice, each in its own rolled-back transaction:
#   fixed      -- 20261217000003 + 20261217000004  -> must PASS
#   vulnerable -- 20261217000003 only              -> must FAIL
# The second run is the counterfactual proof that the test detects the bug.
set -euo pipefail

DB_URL="${DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
DIR="$(cd "$(dirname "$0")" && pwd)"

run_suite() {
  local mode="$1"
  {
    echo "begin;"
    cat "$DIR/../migrations/20261217000003_harden_reserve_commitment_occurrence.sql"
    if [ "$mode" = "fixed" ]; then
      cat "$DIR/../migrations/20261217000004_fix_reserve_balance_guard_null.sql"
    fi
    cat "$DIR/reserve_commitment_balance_guard.sql"
    echo "rollback;"
  } | psql -X "$DB_URL" -v ON_ERROR_STOP=1
}

echo "== fixed revision =="
if ! run_suite fixed; then
  echo "FAILED: the suite does not pass against the corrected revision" >&2
  exit 1
fi

echo "== vulnerable revision (counterfactual) =="
if run_suite vulnerable; then
  echo "FAILED: the suite passed against the vulnerable revision -- it does not prove the bug" >&2
  exit 1
fi
echo "PASS: the suite fails against the vulnerable revision and passes against the fix"
