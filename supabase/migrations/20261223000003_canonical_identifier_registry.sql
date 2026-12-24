-- DE08-B-1: Three-table identifier registry for Gmail duplicate enforcement.
--
-- Purpose: provides an atomic, race-safe mechanism to detect when two Gmail
-- financial candidates share an authoritative identifier (upi_ref, utr, or
-- bank_ref with namespace). These tables are infrastructure only — they do not
-- create, modify or classify transactions. All acceptance logic lives in the
-- accept_gmail_candidate_atomic SECURITY DEFINER RPC (DE08-B-2).
--
-- Tables created:
--   canonical_identifier_keys        — one registry row per unique identifier
--   canonical_identifier_claims      — candidate/transaction associations per key
--   canonical_identifier_separations — pairwise "these are different payments" decisions
--
-- Rollback:
--   DROP TABLE IF EXISTS public.canonical_identifier_separations;
--   DROP TABLE IF EXISTS public.canonical_identifier_claims;
--   DROP TABLE IF EXISTS public.canonical_identifier_keys;
--
-- DO NOT APPLY to production without explicit owner authorization.

-- ── 1. canonical_identifier_keys ────────────────────────────────────────────
-- Serialization point. One row per (user, type, value, namespace).
-- The UNIQUE constraint is what prevents the same identifier being claimed
-- by two concurrent sessions simultaneously — after INSERT ON CONFLICT DO NOTHING
-- the acceptance RPC uses SELECT ... FOR UPDATE on this row to serialize.
--
-- identifier_namespace is NULL for upi_ref and utr (globally unique by design).
-- For bank_ref: namespace is the issuing bank identifier (e.g. 'HDFC', 'ICICI').
-- A bank_ref without namespace is advisory-only and must never be inserted here
-- (enforced by the CHECK constraint below and by the acceptance RPC).

CREATE TABLE public.canonical_identifier_keys (
  id                   uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id              uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  identifier_type      text        NOT NULL,
  identifier_value     text        NOT NULL,
  identifier_namespace text,
  created_at           timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT canonical_identifier_keys_type_check
    CHECK (identifier_type IN ('upi_ref', 'utr', 'bank_ref')),

  -- bank_ref is only authoritative with a known issuing-bank namespace.
  -- upi_ref and utr are globally unique by design and never need a namespace.
  CONSTRAINT canonical_identifier_keys_bank_ref_namespace_check
    CHECK (identifier_type != 'bank_ref' OR identifier_namespace IS NOT NULL),

  -- Serialization boundary: INSERT ON CONFLICT DO NOTHING, then SELECT FOR UPDATE.
  -- upi_ref and utr rows are inserted with NULL namespace (they are globally
  -- unique by design). Without NULLS NOT DISTINCT, two concurrent sessions both
  -- inserting (user, 'upi_ref', 'X', NULL) would each succeed and produce two
  -- separate key rows — breaking the FOR UPDATE serialization. NULLS NOT DISTINCT
  -- (PostgreSQL 15+) treats NULL = NULL for uniqueness, so the second INSERT
  -- fires ON CONFLICT DO NOTHING correctly.
  -- bank_ref rows are always inserted with a non-NULL namespace (enforced by CHECK
  -- above), so NULL namespace bank_ref rows are never inserted here.
  CONSTRAINT canonical_identifier_keys_unique
    UNIQUE NULLS NOT DISTINCT (user_id, identifier_type, identifier_value, identifier_namespace)
);

COMMENT ON TABLE public.canonical_identifier_keys IS
  'DE08-B-1: One registry row per authoritative identifier per user. '
  'Acts as the serialization point for concurrent duplicate checks.';

-- No additional btree index needed: PostgreSQL can use the leading prefix of the
-- UNIQUE 4-column index to satisfy the acceptance RPC's SELECT FOR UPDATE query
-- on (user_id, identifier_type, identifier_value, identifier_namespace).

-- ── 2. canonical_identifier_claims ──────────────────────────────────────────
-- Tracks which Gmail candidates (and resulting transactions) have claimed a key.
-- Multiple claim rows per key are allowed — one per accepted candidate.
-- Soft-deleted transactions leave their claim row intact for audit purposes;
-- the acceptance RPC checks transactions.deleted_at at query time.

CREATE TABLE public.canonical_identifier_claims (
  id             uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  key_id         uuid        NOT NULL REFERENCES public.canonical_identifier_keys(id) ON DELETE CASCADE,
  user_id        uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  candidate_id   uuid        NOT NULL REFERENCES public.gmail_financial_candidates(id) ON DELETE CASCADE,
  transaction_id uuid            NULL REFERENCES public.transactions(id) ON DELETE SET NULL,
  -- Denormalized from the candidate's direction at acceptance time.
  -- NULL should not occur in practice; the direction_not_acceptable RPC guard
  -- fires before any claim is inserted.
  direction      text,
  claimed_at     timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT canonical_identifier_claims_key_candidate_unique
    UNIQUE (key_id, candidate_id)
);

COMMENT ON TABLE public.canonical_identifier_claims IS
  'DE08-B-1: Candidate/transaction associations per identifier key. '
  'Multiple rows allowed per key. Soft-deleted transactions are skipped '
  'at query time (deleted_at IS NULL check in acceptance RPC).';

-- Fast lookup of all claims for a given key (used in the acceptance RPC inner loop).
CREATE INDEX canonical_identifier_claims_key_idx
  ON public.canonical_identifier_claims (key_id);

-- Fast user-scoped reads.
CREATE INDEX canonical_identifier_claims_user_idx
  ON public.canonical_identifier_claims (user_id);

-- Candidate-id lookup: used by acceptance RPC to check idempotency
-- ("has this candidate already been claimed?") without needing key_id.
CREATE INDEX canonical_identifier_claims_candidate_idx
  ON public.canonical_identifier_claims (candidate_id);

-- ── 3. canonical_identifier_separations ─────────────────────────────────────
-- Records explicit pairwise "these are different payments" decisions.
-- Pairwise only: a separation between A and B does NOT authorize C.
-- Canonical pair ordering (a_id < b_id) prevents duplicate rows for the
-- same pair in reverse order.

CREATE TABLE public.canonical_identifier_separations (
  id              uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id         uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  key_id          uuid        NOT NULL REFERENCES public.canonical_identifier_keys(id) ON DELETE CASCADE,
  candidate_a_id  uuid        NOT NULL REFERENCES public.gmail_financial_candidates(id) ON DELETE CASCADE,
  candidate_b_id  uuid        NOT NULL REFERENCES public.gmail_financial_candidates(id) ON DELETE CASCADE,
  confirmed_at    timestamptz NOT NULL DEFAULT now(),

  -- Canonical ordering: candidate_a_id is always the smaller uuid.
  -- Prevents (A,B) and (B,A) both being inserted as separate rows.
  CONSTRAINT canonical_identifier_separations_pair_order_check
    CHECK (candidate_a_id < candidate_b_id),

  CONSTRAINT canonical_identifier_separations_pair_unique
    UNIQUE (key_id, candidate_a_id, candidate_b_id)
);

COMMENT ON TABLE public.canonical_identifier_separations IS
  'DE08-B-1: Explicit pairwise "different payments" decisions. '
  'Pairwise only — a C vs A check is independent of an A-B separation record.';

-- Bidirectional lookup: check if (A, C) or (C, A) is separated for a given key.
CREATE INDEX canonical_identifier_separations_key_a_idx
  ON public.canonical_identifier_separations (key_id, candidate_a_id);

CREATE INDEX canonical_identifier_separations_key_b_idx
  ON public.canonical_identifier_separations (key_id, candidate_b_id);

-- ── 4. Row Level Security ────────────────────────────────────────────────────
-- Authenticated users may only SELECT their own rows.
-- All writes go through SECURITY DEFINER RPCs (accept_gmail_candidate_atomic v4,
-- record_identifier_separation) which bypass RLS via the postgres role.
-- Service-role bypasses RLS for admin/cron reads.

ALTER TABLE public.canonical_identifier_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.canonical_identifier_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.canonical_identifier_separations ENABLE ROW LEVEL SECURITY;

CREATE POLICY "select own canonical_identifier_keys"
  ON public.canonical_identifier_keys
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

CREATE POLICY "select own canonical_identifier_claims"
  ON public.canonical_identifier_claims
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

CREATE POLICY "select own canonical_identifier_separations"
  ON public.canonical_identifier_separations
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

-- ── 5. Grants ────────────────────────────────────────────────────────────────
-- Supabase's default table provisioning grants ALL to anon, authenticated and
-- service_role. For these tables all application writes go through SECURITY
-- DEFINER RPCs (accept_gmail_candidate_atomic v4, record_identifier_separation)
-- which execute as the postgres role. Direct authenticated writes would bypass
-- the ownership validation, FOR UPDATE serialization, and audit trail.
--
-- Pattern follows migration 20261222000001_gmail_candidate_table_privileges.sql:
--   anon:          no access
--   authenticated: SELECT only (reads own rows via RLS)
--   postgres:      full DML (used by SECURITY DEFINER functions)
--   service_role:  full DML (admin/cron reads; bypasses RLS)
--
-- Rollback: GRANT ALL ON TABLE ... TO anon, authenticated;

REVOKE ALL ON public.canonical_identifier_keys        FROM public, anon, authenticated;
REVOKE ALL ON public.canonical_identifier_claims       FROM public, anon, authenticated;
REVOKE ALL ON public.canonical_identifier_separations  FROM public, anon, authenticated;

GRANT SELECT ON public.canonical_identifier_keys        TO authenticated;
GRANT SELECT ON public.canonical_identifier_claims      TO authenticated;
GRANT SELECT ON public.canonical_identifier_separations TO authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.canonical_identifier_keys        TO postgres;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.canonical_identifier_claims      TO postgres;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.canonical_identifier_separations TO postgres;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.canonical_identifier_keys        TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.canonical_identifier_claims      TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.canonical_identifier_separations TO service_role;
