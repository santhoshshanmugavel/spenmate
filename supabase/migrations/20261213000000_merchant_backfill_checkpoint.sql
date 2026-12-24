-- Resumable, exact-match-only historical transaction enrichment.
-- Apply after the shared resolve_merchant_identity(uuid,text) function exists.
-- No transaction is inserted and no financial column is deliberately changed.
-- Rollback: disable callers, then drop the function and the two tables below.

CREATE TABLE public.merchant_backfill_checkpoint (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  cursor_id uuid,
  upper_id uuid,
  cycle bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.merchant_backfill_checkpoint (singleton) VALUES (true);

CREATE TABLE public.merchant_backfill_audit (
  transaction_id uuid PRIMARY KEY REFERENCES public.transactions(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  original_descriptor text NOT NULL,
  normalized_descriptor text,
  resolved_merchant_id uuid REFERENCES public.merchants(id) ON DELETE SET NULL,
  outcome text NOT NULL CHECK (outcome IN ('linked', 'unresolved', 'error')),
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  attempts integer NOT NULL DEFAULT 1,
  last_attempted_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.merchant_backfill_checkpoint ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.merchant_backfill_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.merchant_backfill_checkpoint, public.merchant_backfill_audit FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.merchant_backfill_checkpoint, public.merchant_backfill_audit TO service_role;

-- A checkpoint row serializes workers. Each call commits its cursor and updates
-- together, so an interrupted request can safely retry. Unresolved rows do not
-- block later rows; the next cycle revisits them when the catalogue changes.
CREATE OR REPLACE FUNCTION public.run_merchant_backfill_batch(p_limit integer DEFAULT 50)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  checkpoint public.merchant_backfill_checkpoint%ROWTYPE;
  candidate record;
  resolved_id uuid;
  outcome_name text;
  error_code text;
  scanned integer := 0;
  linked integer := 0;
  unresolved integer := 0;
  errors integer := 0;
  finished boolean := false;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 200 THEN
    RAISE EXCEPTION 'merchant backfill limit must be between 1 and 200';
  END IF;

  SELECT * INTO STRICT checkpoint FROM public.merchant_backfill_checkpoint
    WHERE singleton FOR UPDATE;

  IF checkpoint.upper_id IS NULL THEN
    SELECT id INTO checkpoint.upper_id FROM public.transactions
    WHERE deleted_at IS NULL AND type IN ('income', 'expense')
      AND merchant_identity_id IS NULL AND nullif(btrim(merchant), '') IS NOT NULL
    ORDER BY id DESC LIMIT 1;
    checkpoint.cursor_id := NULL;
    checkpoint.cycle := checkpoint.cycle + 1;
  END IF;

  FOR candidate IN
    SELECT id, user_id, merchant FROM public.transactions
    WHERE deleted_at IS NULL AND type IN ('income', 'expense')
      AND merchant_identity_id IS NULL AND nullif(btrim(merchant), '') IS NOT NULL
      AND id <= checkpoint.upper_id
      AND (checkpoint.cursor_id IS NULL OR id > checkpoint.cursor_id)
    ORDER BY id LIMIT p_limit FOR UPDATE
  LOOP
    scanned := scanned + 1;
    checkpoint.cursor_id := candidate.id;
    resolved_id := NULL;
    error_code := NULL;
    BEGIN
      -- Use the original descriptor, not its normalized form: domain checks in
      -- the matcher must see the original domain and reject unrelated websites.
      resolved_id := public.resolve_merchant_identity(candidate.user_id, candidate.merchant);
      IF resolved_id IS NULL THEN
        outcome_name := 'unresolved';
        unresolved := unresolved + 1;
      ELSE
        UPDATE public.transactions SET merchant_identity_id = resolved_id
        WHERE id = candidate.id AND user_id = candidate.user_id
          AND merchant_identity_id IS NULL AND deleted_at IS NULL
          AND merchant IS NOT DISTINCT FROM candidate.merchant;
        IF FOUND THEN
          outcome_name := 'linked';
          linked := linked + 1;
        ELSE
          outcome_name := 'unresolved';
          unresolved := unresolved + 1;
          resolved_id := NULL;
        END IF;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      error_code := SQLSTATE;
      outcome_name := 'error';
      resolved_id := NULL;
      errors := errors + 1;
    END;

    INSERT INTO public.merchant_backfill_audit
      (transaction_id, user_id, original_descriptor, normalized_descriptor,
       resolved_merchant_id, outcome, evidence, last_attempted_at)
    VALUES
      (candidate.id, candidate.user_id, candidate.merchant,
       public.normalize_merchant_identity_name(candidate.merchant), resolved_id,
       outcome_name, jsonb_strip_nulls(jsonb_build_object(
         'matcher', 'exact_verified_catalogue', 'error_code', error_code)), now())
    ON CONFLICT (transaction_id) DO UPDATE SET
      user_id = EXCLUDED.user_id,
      original_descriptor = EXCLUDED.original_descriptor,
      normalized_descriptor = EXCLUDED.normalized_descriptor,
      resolved_merchant_id = EXCLUDED.resolved_merchant_id,
      outcome = EXCLUDED.outcome,
      evidence = EXCLUDED.evidence,
      attempts = public.merchant_backfill_audit.attempts + 1,
      last_attempted_at = EXCLUDED.last_attempted_at;
  END LOOP;

  IF scanned < p_limit THEN
    checkpoint.cursor_id := NULL;
    checkpoint.upper_id := NULL;
    finished := true;
  END IF;

  UPDATE public.merchant_backfill_checkpoint
    SET cursor_id = checkpoint.cursor_id, upper_id = checkpoint.upper_id,
        cycle = checkpoint.cycle, updated_at = now()
    WHERE singleton;

  RETURN jsonb_build_object('scanned', scanned, 'linked', linked,
    'unresolved', unresolved, 'errors', errors, 'cycle', checkpoint.cycle,
    'cycle_finished', finished);
END;
$$;

REVOKE ALL ON FUNCTION public.run_merchant_backfill_batch(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.run_merchant_backfill_batch(integer) TO service_role;
