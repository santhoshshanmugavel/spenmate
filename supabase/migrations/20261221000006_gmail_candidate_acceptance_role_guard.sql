-- accept_gmail_candidate_atomic — fail-closed role authorization, no JWT-claim
-- mutation, and two correctness fixes found while verifying against a live DB.
--
-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Authorization (the reason for this migration)
-- ─────────────────────────────────────────────────────────────────────────────
-- Migration 20261221000005 guarded with
--     IF auth.uid() IS NOT NULL AND auth.uid() <> p_user_id THEN raise
-- A NULL auth.uid() therefore skipped the comparison for EVERY role that holds
-- EXECUTE, not just service_role. Executed against the 000005 state of a real
-- local database (one rolled-back transaction per case):
--     authenticated DB role, claims without `sub`        -> transaction created
--                                                           for an arbitrary user
--     authenticated DB role, claim role spoofed to
--       service_role, no `sub`                           -> transaction created
--                                                           for an arbitrary user
-- Real PostgREST sets request.jwt.claims from the verified JWT, so reaching this
-- needs a token with role=authenticated and no subject (e.g. a foreign issuer or
-- a custom-claims hook) or any SQL-capable session that can set the claim GUCs.
-- That is not an end-user capability today, but a SECURITY DEFINER function that
-- writes financial rows must not rely on it.
--
-- New contract. The caller is identified by BOTH the JWT role claim
-- (auth.role()) AND the database role Postgres itself enforces
-- (current_setting('role'), which SET ROLE controls and which stays the
-- caller's role inside a SECURITY DEFINER function). They must agree:
--
--   auth.role()      DB role          auth.uid()          result
--   -------------    -------------    ----------------    -------------------------
--   service_role     service_role     (ignored)           ALLOW  server-side path;
--                                                         p_user_id is resolved by
--                                                         the server from the
--                                                         verified session
--   authenticated    authenticated    = p_user_id         ALLOW  caller is the owner
--   authenticated    authenticated    NULL / other user   DENY   not_authorized 42501
--   anything else (anon, postgres, supabase_admin, custom roles, or a claim/DB-role
--   mismatch such as an `authenticated` session claiming service_role)
--                                                         DENY   not_authorized 42501
--
-- A NULL auth.uid() never authorizes anything by itself, and a claim string alone
-- never grants service_role.
--
-- The set_config('request.jwt.claim.sub', ...) call is REMOVED. It was added on the
-- assumption that create_transaction rejects a NULL auth.uid(); the current
-- create_transaction (20260928000008) is
--     if auth.uid() is not null and p_user_id <> auth.uid() then raise ...
-- so a service_role call (NULL uid) already passes, exactly as confirm_command
-- relies on. Executed evidence that the call was also harmful: the transaction-
-- local override outranks request.jwt.claims (auth.uid() prefers the individual
-- GUC) and stayed set after the function returned, so every later statement in the
-- same transaction saw auth.uid() = p_user_id.
--
-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Correctness fixes found by executing the function for the first time
-- ─────────────────────────────────────────────────────────────────────────────
-- a) p_occurred_at was truncated with ::date before create_transaction. Migration
--    20261101000001 documents exactly this as a shipped bug (time-of-day and offset
--    lost). The instant is now passed through unchanged.
-- b) A NULL direction ('unknown') evaluated `direction NOT IN (...)` to NULL, so the
--    rejection was skipped and a NULL type reached create_transaction. It now raises
--    direction_not_acceptable. (The old application path rejected this case.)
-- c) The "already accepted" replay now ignores soft-deleted transactions
--    (AGENTS.md: user-facing reads filter deleted_at IS NULL).
-- d) The candidate UPDATE is asserted to match exactly one pending row; otherwise
--    the whole function (including the transaction it created) rolls back.
--
-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Hardening
-- ─────────────────────────────────────────────────────────────────────────────
-- search_path stays `public, pg_temp` (repo convention, 20260928000005): untrusted
-- roles hold no CREATE on schema public, and pg_temp is searched last for relations
-- and never for functions. Every object is additionally schema-qualified.
--
-- Signature, grants and atomicity are unchanged. Local-only until authorized:
-- DO NOT APPLY to production without explicit authorization.

CREATE OR REPLACE FUNCTION public.accept_gmail_candidate_atomic(
  p_user_id      uuid,
  p_candidate_id uuid,
  p_account_id   uuid,
  p_category_id  uuid,
  p_amount_minor bigint,
  p_occurred_at  timestamptz,
  p_merchant     text default null,
  p_description  text default null
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_jwt_role  text := auth.role();
  v_db_role   text := current_setting('role', true);
  v_caller    uuid;
  v_candidate public.gmail_financial_candidates;
  v_txn       public.transactions;
BEGIN
  -- ── Fail-closed caller authorization (before ANY read or write) ────────────
  IF v_jwt_role = 'service_role' AND v_db_role = 'service_role' THEN
    -- Intended server-side path (Next.js server action via the service-role
    -- client). p_user_id comes from the server's verified session, never from
    -- the browser. Ownership of the candidate, account and category is still
    -- enforced below and inside create_transaction.
    NULL;
  ELSIF v_jwt_role = 'authenticated' AND v_db_role = 'authenticated' THEN
    BEGIN
      v_caller := auth.uid();
    EXCEPTION WHEN invalid_text_representation THEN
      -- A malformed `sub` claim is an unauthenticated context, not a server fault.
      RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
    END;
    IF v_caller IS NULL OR v_caller IS DISTINCT FROM p_user_id THEN
      RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
    END IF;
  ELSE
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;

  -- ── Serialise on the candidate row ─────────────────────────────────────────
  -- A concurrent caller blocks here until the first transaction commits or rolls
  -- back, then re-reads the committed row (READ COMMITTED).
  SELECT * INTO v_candidate
    FROM public.gmail_financial_candidates
   WHERE id = p_candidate_id AND user_id = p_user_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  -- ── Idempotent replay ──────────────────────────────────────────────────────
  IF v_candidate.review_status = 'accepted' THEN
    IF v_candidate.created_transaction_id IS NOT NULL THEN
      SELECT * INTO v_txn
        FROM public.transactions
       WHERE id = v_candidate.created_transaction_id
         AND user_id = p_user_id
         AND deleted_at IS NULL;
      IF FOUND THEN
        RETURN jsonb_build_object(
          'transaction', to_jsonb(v_txn),
          'candidate',   to_jsonb(v_candidate)
        );
      END IF;
    END IF;
    RAISE EXCEPTION 'already_accepted_no_transaction';
  END IF;

  IF v_candidate.review_status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'already_reviewed' USING DETAIL = v_candidate.review_status::text;
  END IF;

  -- Only income/expense candidates can be accepted here. NULL (unknown) is
  -- rejected explicitly: `NULL NOT IN (...)` is NULL, not true.
  IF v_candidate.direction IS NULL OR v_candidate.direction NOT IN ('expense', 'income') THEN
    RAISE EXCEPTION 'direction_not_acceptable' USING DETAIL =
      CASE
        WHEN v_candidate.direction = 'transfer'
          THEN 'Transfer and repayment candidates must be added manually using the Add Transaction form.'
        ELSE 'The transaction type could not be determined. Review the evidence and add manually if needed.'
      END;
  END IF;

  -- ── Atomic write boundary ──────────────────────────────────────────────────
  -- create_transaction (unchanged) validates amount, account eligibility,
  -- category ownership, updates the balance and writes audit_log. The candidate
  -- update below shares this PostgreSQL transaction: both commit or neither does.
  v_txn := public.create_transaction(
    p_user_id      => p_user_id,
    p_account_id   => p_account_id,
    p_type         => v_candidate.direction,
    p_amount_minor => p_amount_minor,
    p_category_id  => p_category_id,
    p_occurred_at  => p_occurred_at,
    p_merchant     => p_merchant,
    p_description  => p_description,
    p_actor        => 'web'
  );

  UPDATE public.gmail_financial_candidates
     SET review_status          = 'accepted',
         created_transaction_id = v_txn.id
   WHERE id            = p_candidate_id
     AND user_id       = p_user_id
     AND review_status = 'pending'
  RETURNING * INTO v_candidate;

  IF NOT FOUND THEN
    -- Cannot happen while the row lock is held; if it ever does, roll back the
    -- transaction created above rather than report success.
    RAISE EXCEPTION 'candidate_update_failed';
  END IF;

  RETURN jsonb_build_object(
    'transaction', to_jsonb(v_txn),
    'candidate',   to_jsonb(v_candidate)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.accept_gmail_candidate_atomic(uuid, uuid, uuid, uuid, bigint, timestamptz, text, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accept_gmail_candidate_atomic(uuid, uuid, uuid, uuid, bigint, timestamptz, text, text)
  TO authenticated, service_role;

COMMENT ON FUNCTION public.accept_gmail_candidate_atomic(uuid, uuid, uuid, uuid, bigint, timestamptz, text, text) IS
  'Atomically accepts a pending Gmail candidate: create_transaction + candidate link in one DB transaction. '
  'Callable by service_role (server path) or by an authenticated user for their own user id only; every other role fails closed.';
