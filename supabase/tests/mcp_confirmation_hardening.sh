#!/usr/bin/env bash
# H2 confirmation-boundary regression suite -- LOCAL database only.
#
# Usage:
#   DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres \
#     ./supabase/tests/mcp_confirmation_hardening.sh
#
# The suite applies the H2 migration and the assertions inside ONE transaction
# and rolls everything back: no schema, grant or fixture persists.
#
# If psql is not installed on the host, pipe the same stream through the local
# Supabase database container instead:
#   { echo "begin;"; \
#     cat supabase/migrations/20261216000001_mcp_confirmation_human_only.sql; \
#     cat supabase/tests/mcp_confirmation_hardening.sql; \
#     echo rollback; } | docker exec -i supabase_db_spencare \
#       psql -U postgres -d postgres -v ON_ERROR_STOP=1
set -euo pipefail

DB_URL="${DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
DIR="$(cd "$(dirname "$0")" && pwd)"

{
  echo "begin;"
  cat "$DIR/../migrations/20261216000001_mcp_confirmation_human_only.sql"
  cat "$DIR/mcp_confirmation_hardening.sql"
  echo "rollback;"
} | psql "$DB_URL" -v ON_ERROR_STOP=1
