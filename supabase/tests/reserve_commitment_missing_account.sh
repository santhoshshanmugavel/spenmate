#!/usr/bin/env bash
# Missing reserve-account fail-closed regression -- LOCAL database only.
#
# Usage:
#   DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres \
#     ./supabase/tests/reserve_commitment_missing_account.sh
#
# Runs the assertions twice, each rolled back:
#   fixed      -- migrations through 20261217000005 -> must PASS
#   vulnerable -- through 20261217000004             -> must FAIL
set -euo pipefail

DB_URL="${DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
case "$DB_URL" in
  *127.0.0.1*|*localhost*) ;;
  *) echo "refusing a non-local DB_URL" >&2; exit 2 ;;
esac
DIR="$(cd "$(dirname "$0")" && pwd)"

run_suite() {
  local mode="$1"
  {
    echo "begin;"
    cat "$DIR/../migrations/20261217000003_harden_reserve_commitment_occurrence.sql"
    cat "$DIR/../migrations/20261217000004_fix_reserve_balance_guard_null.sql"
    if [ "$mode" = "fixed" ]; then
      cat "$DIR/../migrations/20261217000005_fail_closed_missing_reserve_account.sql"
    fi
    cat "$DIR/reserve_commitment_missing_account.sql"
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
