-- Forward repair for the 2027-01-01 account-edit incident. Historical evidence:
-- card_network existed, but 20261228000001 stopped at ADD COLUMN and was marked
-- applied without its value CHECK, comment, or authenticated column UPDATE grant.
-- Migration history alone is not evidence that this contract is installed.
--
-- Additive and repeatable: no row UPDATE/backfill, type conversion, owner change,
-- policy replacement, or table-wide UPDATE grant. Missing columns are nullable
-- text without a default; unexpected existing definitions fail closed.
--
-- The explicit transaction also protects direct SQL execution. Supabase CLI
-- v2.117.0 recognizes authored transaction boundaries and does not nest them
-- (legacy-migration-apply.ts: legacyHasTransactionControl / executeSequentially).
-- Do not wrap this file in an outer transaction expecting to roll it back:
-- PostgreSQL does not nest BEGIN, and this file owns its COMMIT.
--
-- CHECK validation scans existing rows under a table lock. Bound lock waiting
-- and execution; invalid existing values abort without exposing row contents.
-- Do not "fix" failed validation by changing user data or repairing the ledger.
--
-- Rollback requires separate approval and reintroduces the save failure:
--   REVOKE UPDATE (card_network) ON public.accounts FROM authenticated;
-- Retain the column, checks, comment and all user data; prefer a forward repair.

BEGIN;
SET LOCAL search_path = pg_catalog, public;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE public.accounts ADD COLUMN IF NOT EXISTS card_network text;

DO $repair$
DECLARE
  v_column pg_attribute;
  v_constraint pg_constraint;
  -- Compare PostgreSQL's non-pretty canonical rendering, not just the name.
  -- Deliberately reject even differently authored equivalent definitions:
  -- unexpected schema drift needs review, not an automatic constraint rewrite.
  v_values_check constant text :=
    'CHECK (((card_network IS NULL) OR (card_network = ANY (ARRAY['
    '''visa''::text, ''mastercard''::text, ''amex''::text, ''discover''::text, ''diners''::text, '
    '''jcb''::text, ''unionpay''::text, ''rupay''::text, ''interac''::text, ''eftpos''::text, '
    '''cartes_bancaires''::text, ''elo''::text, ''nets''::text, ''other''::text]))))';
  v_type_check constant text :=
    'CHECK (((card_network IS NULL) OR (type = ''credit_card''::account_type)))';
BEGIN
  SELECT * INTO STRICT v_column FROM pg_attribute
  WHERE attrelid = 'public.accounts'::regclass
    AND attname = 'card_network' AND attnum > 0 AND NOT attisdropped;

  IF v_column.atttypid <> 'pg_catalog.text'::regtype
     OR v_column.atttypmod <> -1
     OR v_column.attnotnull
     OR v_column.atthasdef
     OR v_column.attgenerated <> ''
     OR v_column.attidentity <> ''
     OR v_column.attcollation <> (
       SELECT typcollation FROM pg_type WHERE oid = 'pg_catalog.text'::regtype
     ) THEN
    RAISE EXCEPTION 'accounts card_network contract: expected nullable text without a default, identity, generated expression or custom collation';
  END IF;

  SELECT * INTO v_constraint FROM pg_constraint
  WHERE conrelid = 'public.accounts'::regclass
    AND conname = 'accounts_card_network_values';
  IF FOUND THEN
    IF v_constraint.contype <> 'c' OR NOT v_constraint.convalidated
       OR pg_get_constraintdef(v_constraint.oid, false) IS DISTINCT FROM v_values_check THEN
      RAISE EXCEPTION 'accounts card_network contract: incompatible accounts_card_network_values constraint';
    END IF;
  ELSE
    ALTER TABLE public.accounts ADD CONSTRAINT accounts_card_network_values
      CHECK (
        card_network IS NULL OR card_network IN (
          'visa', 'mastercard', 'amex', 'discover', 'diners',
          'jcb', 'unionpay', 'rupay', 'interac', 'eftpos',
          'cartes_bancaires', 'elo', 'nets', 'other'
        )
      );
  END IF;

  -- Normally installed by 20261228000003. Restore it only if absent, including
  -- the supported missing-column recovery path; never replace an existing check.
  SELECT * INTO v_constraint FROM pg_constraint
  WHERE conrelid = 'public.accounts'::regclass
    AND conname = 'accounts_card_network_type_check';
  IF FOUND THEN
    IF v_constraint.contype <> 'c' OR NOT v_constraint.convalidated
       OR pg_get_constraintdef(v_constraint.oid, false) IS DISTINCT FROM v_type_check THEN
      RAISE EXCEPTION 'accounts card_network contract: incompatible accounts_card_network_type_check constraint';
    END IF;
  ELSE
    ALTER TABLE public.accounts ADD CONSTRAINT accounts_card_network_type_check
      CHECK (card_network IS NULL OR type = 'credit_card');
  END IF;
END;
$repair$;

COMMENT ON COLUMN public.accounts.card_network IS
  'Card payment network for credit_card accounts. NULL for all other account '
  'types. Set by the user at card creation; updateable during identity completion. '
  'Values: visa | mastercard | amex | discover | diners | jcb | unionpay | '
  'rupay | interac | eftpos | cartes_bancaires | elo | nets | other.';

GRANT UPDATE (card_network) ON public.accounts TO authenticated;

DO $contract$
DECLARE
  v_allowed constant text[] := ARRAY[
    'name', 'statement_close_day', 'payment_due_day', 'due_date_relationship',
    'institution', 'last4', 'card_network'
  ];
  v_missing text;
  v_exposed text;
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.accounts'::regclass) THEN
    RAISE EXCEPTION 'accounts update contract: RLS must remain enabled';
  END IF;
  IF has_table_privilege('authenticated', 'public.accounts', 'UPDATE')
     OR has_table_privilege('anon', 'public.accounts', 'UPDATE') THEN
    RAISE EXCEPTION 'accounts update contract: client roles must not hold table-wide UPDATE';
  END IF;

  SELECT string_agg(c, ', ' ORDER BY c) INTO v_missing
  FROM unnest(v_allowed) AS expected(c)
  WHERE NOT has_column_privilege('authenticated', 'public.accounts', c, 'UPDATE');
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'accounts update contract: authenticated is missing UPDATE on %', v_missing;
  END IF;

  -- Effective privileges include inherited/PUBLIC/table grants. Enumerate all
  -- actual columns, not a finite denylist: this also denies market_value_as_of
  -- if that column is present, as well as future financial/ownership columns.
  SELECT string_agg(attname::text, ', ' ORDER BY attname) INTO v_exposed
  FROM pg_attribute
  WHERE attrelid = 'public.accounts'::regclass AND attnum > 0 AND NOT attisdropped
    AND attname::text <> ALL(v_allowed)
    AND has_column_privilege('authenticated', 'public.accounts', attname, 'UPDATE');
  IF v_exposed IS NOT NULL THEN
    RAISE EXCEPTION 'accounts update contract: authenticated must not hold UPDATE on %', v_exposed;
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = 'public.accounts'::regclass AND attnum > 0 AND NOT attisdropped
      AND has_column_privilege('anon', 'public.accounts', attname, 'UPDATE')
  ) THEN
    RAISE EXCEPTION 'accounts update contract: anon must not hold any column UPDATE';
  END IF;
END;
$contract$;

COMMIT;
