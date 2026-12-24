-- DE08-B-9: Canonical Identifier Direction Database Constraint
--
-- Adds NOT NULL and a named CHECK constraint to canonical_identifier_claims.direction.
--
-- Background:
--   The B-1 migration (20261223000003) intentionally left direction nullable with
--   the comment "NULL should not occur in practice; the direction_not_acceptable
--   RPC guard fires before any claim is inserted."
--
--   The B-2 migration (20261224000001) accept_gmail_candidate_atomic v4 enforces
--   this at the application level (Step 4: direction IS NULL OR NOT IN
--   ('expense','income') → raises direction_not_acceptable before claim INSERT).
--
--   This migration adds database-level enforcement as defense-in-depth:
--   - NOT NULL: matches the documented intent; prevents NULL via any future write path
--   - CHECK: enforces only 'expense' and 'income' are accepted
--
-- Safety:
--   Pre-migration: table was verified empty (0 rows) in local dev.
--   The only production write path (accept_gmail_candidate_atomic) already
--   enforces this invariant, so no existing rows are expected to violate it.
--
-- Rollback:
--   ALTER TABLE public.canonical_identifier_claims
--     ALTER COLUMN direction DROP NOT NULL;
--   ALTER TABLE public.canonical_identifier_claims
--     DROP CONSTRAINT canonical_identifier_claims_direction_check;

BEGIN;

-- Enforce non-nullability. PostgreSQL scans the table to confirm zero NULLs
-- before accepting this change. Fails fast if any NULL exists.
ALTER TABLE public.canonical_identifier_claims
  ALTER COLUMN direction SET NOT NULL;

-- Named CHECK constraint — rejected values produce SQLSTATE 23514.
-- NULL is additionally rejected by the NOT NULL constraint above (SQLSTATE 23502).
-- CHECK alone would not reject NULL because an unknown result is accepted by PostgreSQL.
ALTER TABLE public.canonical_identifier_claims
  ADD CONSTRAINT canonical_identifier_claims_direction_check
    CHECK (direction IN ('expense', 'income'));

COMMENT ON COLUMN public.canonical_identifier_claims.direction IS
  'DE08-B-9: Direction of the accepted candidate at claim time. '
  'NOT NULL and constrained to (''expense'', ''income'') at the database level. '
  'Only ''expense'' and ''income'' are supported (transfers raise direction_not_acceptable '
  'before any claim is inserted by accept_gmail_candidate_atomic).';

COMMIT;
