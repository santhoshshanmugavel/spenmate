-- Release gate: verifies the accounts.card_network schema contract.
-- Read-only: never changes the database.
-- Never trusts migration history. Raises an exception if any check fails.
-- Usage:
--   psql "$DB_URL" -f supabase/tests/card-schema-gate.sql
-- Exit code 0 = all checks passed. Any failure produces output starting with FAIL.

DO $gate$
DECLARE
  v_col          pg_attribute%ROWTYPE;
  v_comment      text;
  v_check_values text;
  v_check_type   text;
  v_fail_count   integer := 0;
  v_pass_count   integer := 0;
BEGIN
  RAISE INFO '=== card-schema-gate starting ===';

  -- G1: column present.
  SELECT * INTO v_col FROM pg_attribute
  WHERE attrelid = 'public.accounts'::regclass
    AND attname = 'card_network' AND attnum > 0 AND NOT attisdropped;
  IF NOT FOUND THEN
    RAISE WARNING 'FAIL  G1 card_network column does not exist — cannot continue';
    RAISE EXCEPTION 'card-schema-gate: G1 fatal, column absent' USING ERRCODE = 'P0001';
  END IF;
  RAISE INFO 'PASS  G1 card_network column exists';
  v_pass_count := v_pass_count + 1;

  IF v_col.atttypid = 'pg_catalog.text'::regtype THEN
    RAISE INFO 'PASS  G2 card_network is text';
    v_pass_count := v_pass_count + 1;
  ELSE
    RAISE WARNING 'FAIL  G2 card_network is not text';
    v_fail_count := v_fail_count + 1;
  END IF;

  IF NOT v_col.attnotnull THEN
    RAISE INFO 'PASS  G3 card_network is nullable';
    v_pass_count := v_pass_count + 1;
  ELSE
    RAISE WARNING 'FAIL  G3 card_network is NOT NULL (should be nullable)';
    v_fail_count := v_fail_count + 1;
  END IF;

  IF NOT v_col.atthasdef THEN
    RAISE INFO 'PASS  G4 card_network has no default';
    v_pass_count := v_pass_count + 1;
  ELSE
    RAISE WARNING 'FAIL  G4 card_network has an unexpected default';
    v_fail_count := v_fail_count + 1;
  END IF;

  -- G5: column comment non-empty.
  SELECT col_description('public.accounts'::regclass, v_col.attnum) INTO v_comment;
  IF v_comment IS NOT NULL AND length(v_comment) > 20 THEN
    RAISE INFO 'PASS  G5 card_network has a column comment';
    v_pass_count := v_pass_count + 1;
  ELSE
    RAISE WARNING 'FAIL  G5 card_network column comment is absent or too short';
    v_fail_count := v_fail_count + 1;
  END IF;

  -- G6: values CHECK validated.
  SELECT pg_get_constraintdef(oid, false) INTO v_check_values
  FROM pg_constraint
  WHERE conrelid = 'public.accounts'::regclass
    AND conname = 'accounts_card_network_values'
    AND contype = 'c' AND convalidated;
  IF v_check_values IS NOT NULL THEN
    RAISE INFO 'PASS  G6 accounts_card_network_values CHECK is validated';
    v_pass_count := v_pass_count + 1;
  ELSE
    RAISE WARNING 'FAIL  G6 accounts_card_network_values CHECK is absent or unvalidated';
    v_fail_count := v_fail_count + 1;
  END IF;

  IF v_check_values IS NOT NULL THEN
    IF v_check_values LIKE '%visa%' AND v_check_values LIKE '%mastercard%'
       AND v_check_values LIKE '%rupay%' AND v_check_values LIKE '%cartes_bancaires%'
       AND v_check_values LIKE '%IS NULL%' THEN
      RAISE INFO 'PASS  G7 values CHECK covers required networks and permits NULL';
      v_pass_count := v_pass_count + 1;
    ELSE
      RAISE WARNING 'FAIL  G7 values CHECK is missing networks or does not permit NULL';
      v_fail_count := v_fail_count + 1;
    END IF;
  END IF;

  -- G8: type CHECK validated.
  SELECT pg_get_constraintdef(oid, false) INTO v_check_type
  FROM pg_constraint
  WHERE conrelid = 'public.accounts'::regclass
    AND conname = 'accounts_card_network_type_check'
    AND contype = 'c' AND convalidated;
  IF v_check_type IS NOT NULL AND v_check_type LIKE '%credit_card%' THEN
    RAISE INFO 'PASS  G8 accounts_card_network_type_check is validated';
    v_pass_count := v_pass_count + 1;
  ELSE
    RAISE WARNING 'FAIL  G8 accounts_card_network_type_check is absent, unvalidated, or wrong';
    v_fail_count := v_fail_count + 1;
  END IF;

  -- G9: authenticated column UPDATE privilege.
  IF has_column_privilege('authenticated', 'public.accounts', 'card_network', 'UPDATE') THEN
    RAISE INFO 'PASS  G9 authenticated has UPDATE(card_network)';
    v_pass_count := v_pass_count + 1;
  ELSE
    RAISE WARNING 'FAIL  G9 authenticated is missing UPDATE(card_network)';
    v_fail_count := v_fail_count + 1;
  END IF;

  -- G10: no table-wide UPDATE.
  IF NOT has_table_privilege('authenticated', 'public.accounts', 'UPDATE') THEN
    RAISE INFO 'PASS  G10 authenticated does not hold table-wide UPDATE';
    v_pass_count := v_pass_count + 1;
  ELSE
    RAISE WARNING 'FAIL  G10 authenticated holds table-wide UPDATE (too broad)';
    v_fail_count := v_fail_count + 1;
  END IF;

  -- G11: RLS enabled.
  IF (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.accounts'::regclass) THEN
    RAISE INFO 'PASS  G11 RLS is enabled on accounts';
    v_pass_count := v_pass_count + 1;
  ELSE
    RAISE WARNING 'FAIL  G11 RLS is disabled on accounts';
    v_fail_count := v_fail_count + 1;
  END IF;

  RAISE INFO '';
  RAISE INFO '=== card-schema-gate: % pass, % fail ===', v_pass_count, v_fail_count;
  IF v_fail_count > 0 THEN
    RAISE EXCEPTION 'card-schema-gate: % check(s) failed — see FAIL lines above', v_fail_count
      USING ERRCODE = 'P0001';
  END IF;
  RAISE INFO 'card-schema-gate: ALL CHECKS PASSED';
END;
$gate$;
