#!/usr/bin/env bash
# H3 containment regression suite -- LOCAL database only.
#
# Usage:
#   DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres \
#     ./supabase/tests/loans_legacy_containment.sh
#
# Applies the H3 guard migration and the assertions in ONE transaction and
# rolls everything back: no schema, grant or fixture persists.
#
# The suite additionally checks the REPOSITORY-defined ACL state: no migration
# may grant EXECUTE on the delegates to a client role, so a passing live-ACL
# check cannot be an accident of local drift.
#
# If psql is not installed on the host, pipe the stream through the local
# Supabase container instead (see mcp_confirmation_hardening.sh).
set -euo pipefail

DB_URL="${DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
DIR="$(cd "$(dirname "$0")" && pwd)"

if grep -riE "grant (execute|all) on function (public\.)?confirm_command_pre_(settlement|refund)" "$DIR/../migrations" >/dev/null; then
  echo "FAILED: a migration grants EXECUTE on a delegate to a client role" >&2
  exit 1
fi
if grep -riE "alter default privileges.*grant (execute|all) on function" "$DIR/../migrations" >/dev/null; then
  echo "FAILED: default privileges could grant EXECUTE on new functions" >&2
  exit 1
fi

{
  echo "begin;"
  cat "$DIR/../migrations/20261216000001_mcp_confirmation_human_only.sql"
  cat "$DIR/../migrations/20261216000002_contain_legacy_loan_commands.sql"
  cat "$DIR/loans_legacy_containment.sql"
  echo "rollback;"
} | psql "$DB_URL" -v ON_ERROR_STOP=1
