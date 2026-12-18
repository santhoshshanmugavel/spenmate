#!/usr/bin/env bash
# reserve_commitment_occurrence authorization suite -- LOCAL database only.
#
# Usage:
#   DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres \
#     ./supabase/tests/reserve_commitment_occurrence_auth.sh
#
# Applies the hardening migration and the assertions in ONE transaction and
# rolls everything back: no schema, grant or fixture persists.
#
# Precondition: a fully migrated local Supabase stack (except this migration),
# with the standard Supabase roles. Local migration drift is documented in the
# Phase 4/Phase 3 reports and is not created by this suite.
set -euo pipefail

DB_URL="${DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
DIR="$(cd "$(dirname "$0")" && pwd)"

{
  echo "begin;"
  cat "$DIR/../migrations/20261217000003_harden_reserve_commitment_occurrence.sql"
  cat "$DIR/reserve_commitment_occurrence_auth.sql"
  echo "rollback;"
} | psql -X "$DB_URL" -v ON_ERROR_STOP=1
