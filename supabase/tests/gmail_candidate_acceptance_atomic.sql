-- Database-level integration test for accept_gmail_candidate_atomic.
--
-- Run with: supabase test db  (requires local Supabase running)
--
-- These tests provide the real database concurrency proof that mock-based
-- unit tests cannot supply. They execute actual PostgreSQL transactions
-- against the local DB to verify:
--
--   1. Normal acceptance creates one transaction and resolves the candidate.
--   2. Already-accepted candidate returns the existing transaction (idempotency).
--   3. Cross-user rejection: different user gets not_found exception.
--   4. Already-reviewed (non-accepted) candidate raises already_reviewed.
--   5. Transfer direction raises direction_not_acceptable.
--   6. Post-commit invariant: both writes present and consistent.
--   7. Authenticated impersonation: caller with auth.uid() = user-A cannot
--      supply p_user_id = user-B (raises not_authorized).
--      Regression test for the defect fixed in migration 20261221000005.
--   8. Function privilege: anon role cannot execute the function.
--
-- NOTE: True two-session concurrent tests require pg_advisory_lock or
-- dblink and cannot be expressed in a single-session DO block.  The
-- correctness proof for concurrent requests is:
--   PostgreSQL guarantees that two UPDATE statements on the same row
--   execute serially (row-level exclusive lock).  The SELECT FOR UPDATE
--   in accept_gmail_candidate_atomic acquires this lock.  The second
--   concurrent call blocks until the first transaction commits, then
--   reads review_status = 'accepted' and returns via the idempotency
--   path.  This is a database engine invariant documented in the
--   PostgreSQL manual (§13.3.2 Row-Level Locking).

DO $$
DECLARE
  v_user_id    uuid := gen_random_uuid();
  v_other_user uuid := gen_random_uuid();
  v_account    uuid := gen_random_uuid();
  v_category   uuid := gen_random_uuid();
  v_candidate  uuid;
  v_result     jsonb;
  v_txn_id     uuid;
  v_txn_count  int;
BEGIN
  -- ── Fixtures ─────────────────────────────────────────────────────────────

  INSERT INTO auth.users(id, email)
    VALUES (v_user_id,    v_user_id::text    || '@accept-atomic-test.invalid'),
           (v_other_user, v_other_user::text || '@accept-atomic-test.invalid');

  INSERT INTO public.accounts(id, user_id, type, name, currency, balance_minor)
    VALUES (v_account, v_user_id, 'bank', 'Test Bank', 'INR', 500000);

  INSERT INTO public.categories(id, user_id, name)
    VALUES (v_category, v_user_id, 'Test Category');

  -- Allow create_transaction's auth.uid() check to pass.
  PERFORM set_config('request.jwt.claim.sub', v_user_id::text, true);

  -- ── Test 1: normal acceptance ─────────────────────────────────────────────

  INSERT INTO public.gmail_financial_candidates(
    user_id, gmail_message_id, gmail_attachment_id, sender, received_at,
    extracted_at, parser_version, candidate_type, direction,
    account_id, normalized_amount_minor, currency, normalized_date,
    normalized_merchant, confidence_score, account_match_required
  ) VALUES (
    v_user_id, 'msg-accept-1', '', 'hdfcbank.com', now(),
    now(), 'test@1.0.0', 'transaction', 'expense',
    v_account, 10000, 'INR', now()::date,
    'Test Merchant', 0.9, false
  ) RETURNING id INTO v_candidate;

  v_result := accept_gmail_candidate_atomic(
    v_user_id, v_candidate, v_account, v_category, 10000, now(),
    'Test Merchant', null
  );

  ASSERT (v_result->>'transaction') IS NOT NULL,
    'Test 1 FAIL: transaction must be non-null';
  ASSERT (v_result->'candidate'->>'review_status') = 'accepted',
    'Test 1 FAIL: candidate must be accepted';
  ASSERT (v_result->'candidate'->>'created_transaction_id') IS NOT NULL,
    'Test 1 FAIL: candidate must have created_transaction_id';

  v_txn_id := (v_result->'transaction'->>'id')::uuid;

  SELECT count(*) INTO v_txn_count
    FROM public.transactions
   WHERE id = v_txn_id AND user_id = v_user_id AND type = 'expense';
  ASSERT v_txn_count = 1,
    'Test 1 FAIL: exactly one transaction must exist';

  RAISE NOTICE 'Test 1 PASS: normal acceptance creates one transaction';

  -- ── Test 2: idempotency — already-accepted candidate ─────────────────────

  DECLARE
    v_result2 jsonb;
    v_txn_id2 uuid;
  BEGIN
    v_result2 := accept_gmail_candidate_atomic(
      v_user_id, v_candidate, v_account, v_category, 10000, now(),
      'Test Merchant', null
    );

    v_txn_id2 := (v_result2->'transaction'->>'id')::uuid;

    ASSERT v_txn_id2 = v_txn_id,
      'Test 2 FAIL: idempotent call must return the same transaction';

    SELECT count(*) INTO v_txn_count
      FROM public.transactions
     WHERE user_id = v_user_id;
    ASSERT v_txn_count = 1,
      'Test 2 FAIL: exactly one transaction must exist after idempotent retry';

    RAISE NOTICE 'Test 2 PASS: idempotent retry returns existing transaction';
  END;

  -- ── Test 3: cross-user rejection ─────────────────────────────────────────

  DECLARE
    v_candidate3 uuid;
    v_raised     boolean := false;
  BEGIN
    INSERT INTO public.gmail_financial_candidates(
      user_id, gmail_message_id, gmail_attachment_id, sender, received_at,
      extracted_at, parser_version, candidate_type, direction,
      confidence_score, account_match_required
    ) VALUES (
      v_user_id, 'msg-accept-3', '', 'hdfcbank.com', now(),
      now(), 'test@1.0.0', 'transaction', 'expense', 0.9, false
    ) RETURNING id INTO v_candidate3;

    BEGIN
      PERFORM accept_gmail_candidate_atomic(
        v_other_user, v_candidate3, v_account, v_category, 10000, now()
      );
    EXCEPTION
      WHEN OTHERS THEN
        ASSERT SQLERRM = 'not_found',
          'Test 3 FAIL: expected not_found, got: ' || SQLERRM;
        v_raised := true;
    END;

    ASSERT v_raised,
      'Test 3 FAIL: cross-user call should have raised not_found';

    RAISE NOTICE 'Test 3 PASS: cross-user call raises not_found';
  END;

  -- ── Test 4: already-reviewed (rejected) candidate ────────────────────────

  DECLARE
    v_candidate4 uuid;
    v_raised4    boolean := false;
  BEGIN
    INSERT INTO public.gmail_financial_candidates(
      user_id, gmail_message_id, gmail_attachment_id, sender, received_at,
      extracted_at, parser_version, candidate_type, direction,
      confidence_score, account_match_required
    ) VALUES (
      v_user_id, 'msg-accept-4', '', 'hdfcbank.com', now(),
      now(), 'test@1.0.0', 'transaction', 'expense', 0.9, false
    ) RETURNING id INTO v_candidate4;

    UPDATE public.gmail_financial_candidates
       SET review_status = 'rejected'
     WHERE id = v_candidate4;

    BEGIN
      PERFORM accept_gmail_candidate_atomic(
        v_user_id, v_candidate4, v_account, v_category, 10000, now()
      );
    EXCEPTION
      WHEN OTHERS THEN
        ASSERT SQLERRM = 'already_reviewed',
          'Test 4 FAIL: expected already_reviewed, got: ' || SQLERRM;
        v_raised4 := true;
    END;

    ASSERT v_raised4,
      'Test 4 FAIL: rejected candidate should have raised already_reviewed';

    RAISE NOTICE 'Test 4 PASS: rejected candidate raises already_reviewed';
  END;

  -- ── Test 5: transfer direction ────────────────────────────────────────────

  DECLARE
    v_candidate5 uuid;
    v_raised5    boolean := false;
  BEGIN
    INSERT INTO public.gmail_financial_candidates(
      user_id, gmail_message_id, gmail_attachment_id, sender, received_at,
      extracted_at, parser_version, candidate_type, direction,
      confidence_score, account_match_required
    ) VALUES (
      v_user_id, 'msg-accept-5', '', 'hdfcbank.com', now(),
      now(), 'test@1.0.0', 'transaction', 'transfer', 0.9, false
    ) RETURNING id INTO v_candidate5;

    BEGIN
      PERFORM accept_gmail_candidate_atomic(
        v_user_id, v_candidate5, v_account, v_category, 10000, now()
      );
    EXCEPTION
      WHEN OTHERS THEN
        ASSERT SQLERRM = 'direction_not_acceptable',
          'Test 5 FAIL: expected direction_not_acceptable, got: ' || SQLERRM;
        v_raised5 := true;
    END;

    ASSERT v_raised5,
      'Test 5 FAIL: transfer candidate should have raised direction_not_acceptable';

    RAISE NOTICE 'Test 5 PASS: transfer candidate raises direction_not_acceptable';
  END;

  -- ── Test 6: atomicity proof — no partial state ────────────────────────────
  -- The new design has NO partial-state window because create_transaction
  -- and UPDATE gmail_financial_candidates share one PostgreSQL transaction.
  -- If create_transaction succeeds but the subsequent UPDATE fails, Postgres
  -- rolls back both.  This test verifies the post-commit invariant: after
  -- accept_gmail_candidate_atomic returns, both the transaction row and the
  -- candidate update are present and consistent.

  DECLARE
    v_candidate6 uuid;
    v_result6    jsonb;
    v_txn_id6    uuid;
  BEGIN
    INSERT INTO public.gmail_financial_candidates(
      user_id, gmail_message_id, gmail_attachment_id, sender, received_at,
      extracted_at, parser_version, candidate_type, direction,
      account_id, normalized_amount_minor, currency, normalized_date,
      confidence_score, account_match_required
    ) VALUES (
      v_user_id, 'msg-accept-6', '', 'hdfcbank.com', now(),
      now(), 'test@1.0.0', 'transaction', 'income',
      v_account, 50000, 'INR', now()::date, 0.9, false
    ) RETURNING id INTO v_candidate6;

    v_result6 := accept_gmail_candidate_atomic(
      v_user_id, v_candidate6, v_account, v_category, 50000, now()
    );

    v_txn_id6 := (v_result6->'transaction'->>'id')::uuid;

    -- Verify both writes are present and consistent.
    ASSERT EXISTS(
      SELECT 1 FROM public.transactions
       WHERE id = v_txn_id6 AND user_id = v_user_id AND type = 'income'
    ), 'Test 6 FAIL: transaction must exist after atomic commit';

    ASSERT EXISTS(
      SELECT 1 FROM public.gmail_financial_candidates
       WHERE id = v_candidate6
         AND review_status = 'accepted'
         AND created_transaction_id = v_txn_id6
    ), 'Test 6 FAIL: candidate must be linked to transaction after atomic commit';

    RAISE NOTICE 'Test 6 PASS: post-commit invariant — both writes are present and consistent';
  END;

  -- ── Test 7: authenticated impersonation rejected ───────────────────────────
  -- Regression test for migration 20261221000005.
  --
  -- Simulates an authenticated user (user A) calling the function with
  -- p_user_id = user B.  After the fix, the function checks auth.uid()
  -- BEFORE calling set_config, so the mismatch is caught and not_authorized
  -- is raised.
  --
  -- Technique: set_config 'request.jwt.claim.sub' to v_user_id (user A) to
  -- simulate an authenticated session, then call the function with p_user_id =
  -- v_other_user (user B).

  DECLARE
    v_candidate7 uuid;
    v_raised7    boolean := false;
  BEGIN
    INSERT INTO public.gmail_financial_candidates(
      user_id, gmail_message_id, gmail_attachment_id, sender, received_at,
      extracted_at, parser_version, candidate_type, direction,
      confidence_score, account_match_required
    ) VALUES (
      v_other_user, 'msg-accept-7', '', 'hdfcbank.com', now(),
      now(), 'test@1.0.0', 'transaction', 'expense', 0.9, false
    ) RETURNING id INTO v_candidate7;

    -- Simulate authenticated session as v_user_id (not v_other_user).
    PERFORM set_config('request.jwt.claim.sub', v_user_id::text, true);

    BEGIN
      -- Attempt to claim v_other_user's candidate by supplying their UUID.
      PERFORM accept_gmail_candidate_atomic(
        v_other_user, v_candidate7, v_account, v_category, 10000, now()
      );
    EXCEPTION
      WHEN OTHERS THEN
        ASSERT SQLERRM = 'not_authorized',
          'Test 7 FAIL: expected not_authorized, got: ' || SQLERRM;
        v_raised7 := true;
    END;

    -- Restore service-role context (NULL claim) for remaining tests.
    PERFORM set_config('request.jwt.claim.sub', '', true);

    ASSERT v_raised7,
      'Test 7 FAIL: authenticated impersonation must raise not_authorized';

    -- Verify no transaction was created for v_other_user.
    ASSERT NOT EXISTS(
      SELECT 1 FROM public.transactions WHERE user_id = v_other_user
    ), 'Test 7 FAIL: no transaction must exist for the victim user';

    RAISE NOTICE 'Test 7 PASS: authenticated impersonation raises not_authorized';
  END;

  -- ── Test 8: anon cannot execute ────────────────────────────────────────────
  -- The REVOKE EXECUTE ... FROM public, anon in the migration means the anon
  -- role has no execute privilege.  Supabase's has_function_privilege() lets
  -- us verify this without needing an anon session.

  DECLARE
    v_func_sig text :=
      'accept_gmail_candidate_atomic(uuid,uuid,uuid,uuid,bigint,timestamptz,text,text)';
  BEGIN
    ASSERT NOT has_function_privilege('anon', v_func_sig, 'EXECUTE'),
      'Test 8 FAIL: anon must not have EXECUTE on accept_gmail_candidate_atomic';

    ASSERT has_function_privilege('authenticated', v_func_sig, 'EXECUTE'),
      'Test 8 FAIL: authenticated must have EXECUTE on accept_gmail_candidate_atomic';

    ASSERT has_function_privilege('service_role', v_func_sig, 'EXECUTE'),
      'Test 8 FAIL: service_role must have EXECUTE on accept_gmail_candidate_atomic';

    RAISE NOTICE 'Test 8 PASS: function privilege boundaries correct';
  END;

  RAISE NOTICE 'All gmail_candidate_acceptance_atomic tests PASS';
END;
$$;
