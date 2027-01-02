-- P0 — MCP Bulk Transaction Import: schema extensions and RPC.
--
-- Extends the existing import batch system (Phase 15/16) to support
-- structured multi-account, multi-transaction batches submitted directly
-- from MCP clients (ChatGPT, Claude, Spensa AI) without requiring a file
-- upload. The existing `confirm_import_batch` RPC and file-based import
-- flow are unchanged.
--
-- Changes:
--   A. Add 'mcp' to import_source_type enum
--   B. Add idempotency_key and batch_name to import_batches
--   C. Add extended columns to import_staged_transactions for per-row
--      account, full timestamptz, deduplication reference, and
--      customer-confirmed category/corrections
--   D. New confirm_mcp_import_batch RPC — multi-account, credit-card
--      aware, calls canonical create_transaction per row
--
-- Rollback notes:
--   ALTER TYPE ADD VALUE is irreversible in PostgreSQL (cannot remove enum
--   values). The new columns on both tables are nullable and additive.
--   confirm_mcp_import_batch can be dropped:
--     DROP FUNCTION IF EXISTS public.confirm_mcp_import_batch(uuid, uuid, public.audit_actor);
--   To revert table columns:
--     ALTER TABLE public.import_batches DROP COLUMN IF EXISTS idempotency_key, DROP COLUMN IF EXISTS batch_name;
--     ALTER TABLE public.import_staged_transactions DROP COLUMN IF EXISTS account_id,
--       DROP COLUMN IF EXISTS occurred_at, DROP COLUMN IF EXISTS external_reference,
--       DROP COLUMN IF EXISTS client_transaction_id, DROP COLUMN IF EXISTS confirmed_category_id,
--       DROP COLUMN IF EXISTS item_name, DROP COLUMN IF EXISTS transaction_description,
--       DROP COLUMN IF EXISTS currency;

-- ─────────────────────────────────────────────────────────────────────────────
-- Part A: Add 'mcp' source type
-- ─────────────────────────────────────────────────────────────────────────────
ALTER TYPE public.import_source_type ADD VALUE IF NOT EXISTS 'mcp'
;
-- ─────────────────────────────────────────────────────────────────────────────
-- Part B: import_batches — idempotency and naming
-- ─────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.import_batches
  ADD COLUMN IF NOT EXISTS idempotency_key text,
  ADD COLUMN IF NOT EXISTS batch_name text
;
-- Unique partial index: one idempotency_key per user.
-- NULL values are excluded so non-MCP batches remain unaffected.
CREATE UNIQUE INDEX IF NOT EXISTS import_batches_user_idempotency_key_uidx
  ON public.import_batches (user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL
;
-- ─────────────────────────────────────────────────────────────────────────────
-- Part C: import_staged_transactions — per-row extensions for MCP batches
-- ─────────────────────────────────────────────────────────────────────────────

-- Per-row account: overrides import_batches.account_id for multi-account batches.
-- NULL for file-based imports (they use the batch-level account_id).
ALTER TABLE public.import_staged_transactions
  ADD COLUMN IF NOT EXISTS account_id uuid REFERENCES public.accounts(id)
;
-- Full ISO 8601 timestamp from the source (bank alert, invoice, etc.).
-- Overrides normalized_date when present. NULL for file-based imports.
ALTER TABLE public.import_staged_transactions
  ADD COLUMN IF NOT EXISTS occurred_at timestamptz
;
-- Bank UTR, UPI reference, merchant order ID, payment gateway reference.
-- Primary deduplication signal: if two records share the same
-- external_reference + account, they describe the same payment.
ALTER TABLE public.import_staged_transactions
  ADD COLUMN IF NOT EXISTS external_reference text
;
-- AI-supplied stable per-transaction ID for recovery and idempotency.
-- Allows resuming an interrupted import without re-submitting already-staged rows.
ALTER TABLE public.import_staged_transactions
  ADD COLUMN IF NOT EXISTS client_transaction_id text
;
-- Customer-confirmed category: takes precedence over suggested_category_id
-- during confirm_mcp_import_batch. Preserves the customer's reviewed choice
-- through the entire import lifecycle.
ALTER TABLE public.import_staged_transactions
  ADD COLUMN IF NOT EXISTS confirmed_category_id uuid REFERENCES public.categories(id)
;
-- Item/product name for itemized or named-product purchases.
-- Used as the transaction's item_name during import confirmation.
ALTER TABLE public.import_staged_transactions
  ADD COLUMN IF NOT EXISTS item_name text
;
-- Additional description or memo from the source document.
ALTER TABLE public.import_staged_transactions
  ADD COLUMN IF NOT EXISTS transaction_description text
;
-- Per-row source currency (informational; authoritative currency comes from
-- the account at import time via create_transaction).
ALTER TABLE public.import_staged_transactions
  ADD COLUMN IF NOT EXISTS currency char(3)
;
-- Index for client_transaction_id recovery lookups within a batch.
CREATE INDEX IF NOT EXISTS import_staged_client_txn_id_idx
  ON public.import_staged_transactions (import_batch_id, client_transaction_id)
  WHERE client_transaction_id IS NOT NULL
;
-- ─────────────────────────────────────────────────────────────────────────────
-- Part D: confirm_mcp_import_batch
--
-- Multi-account, credit-card-aware confirmation RPC for MCP-sourced batches.
--
-- Key differences from confirm_import_batch:
-- 1. Requires source_type = 'mcp' (safety guard: never run the wrong RPC).
-- 2. Per-row account_id: COALESCE(row.account_id, batch.account_id).
-- 3. Per-row occurred_at: COALESCE(row.occurred_at, row.normalized_date::timestamptz).
-- 4. Category: COALESCE(row.confirmed_category_id, row.suggested_category_id).
-- 5. Delegates to create_transaction per row (handles balance/credit_used updates
--    for bank, cash, AND credit_card accounts, plus audit log).
-- 6. The batch-level account_id may be NULL when every row has its own account_id.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.confirm_mcp_import_batch(
  p_user_id       uuid,
  p_import_batch_id uuid,
  p_actor         public.audit_actor DEFAULT 'web'::public.audit_actor
)
RETURNS public.import_batches
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_batch                    public.import_batches;
  v_row                      public.import_staged_transactions;
  v_txn                      public.transactions;
  v_effective_account_id     uuid;
  v_effective_occurred_at    timestamptz;
  v_effective_category_id    uuid;
  v_imported_count           integer := 0;
BEGIN
  IF auth.uid() IS NULL OR p_user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;

  -- Lock the batch row first — same concurrent-confirmation safety as
  -- confirm_import_batch: a second concurrent call blocks here until
  -- the first commits, then sees status = 'confirmed' and raises.
  SELECT * INTO v_batch
    FROM public.import_batches
    WHERE id = p_import_batch_id AND user_id = p_user_id
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'import_batch_not_found';
  END IF;

  IF v_batch.status <> 'awaiting_review' THEN
    RAISE EXCEPTION 'import_batch_not_confirmable';
  END IF;

  -- Safety guard: only run this RPC for MCP-sourced batches.
  IF v_batch.source_type <> 'mcp' THEN
    RAISE EXCEPTION 'not_mcp_batch';
  END IF;

  -- Process only accepted/edited rows (same semantics as confirm_import_batch).
  FOR v_row IN
    SELECT *
      FROM public.import_staged_transactions
      WHERE import_batch_id = p_import_batch_id
        AND review_status IN ('accepted', 'edited')
      ORDER BY COALESCE(occurred_at, normalized_date::timestamptz), id
      FOR UPDATE
  LOOP
    -- Account resolution: per-row wins over batch-level.
    v_effective_account_id := COALESCE(v_row.account_id, v_batch.account_id);
    IF v_effective_account_id IS NULL THEN
      RAISE EXCEPTION 'import_batch_account_not_identified';
    END IF;

    -- Timestamp resolution: full ISO timestamp wins over date-only.
    v_effective_occurred_at := COALESCE(v_row.occurred_at, v_row.normalized_date::timestamptz);

    -- Category resolution: customer-confirmed wins over ML suggestion.
    v_effective_category_id := COALESCE(v_row.confirmed_category_id, v_row.suggested_category_id);
    IF v_effective_category_id IS NULL THEN
      RAISE EXCEPTION 'category_required';
    END IF;

    -- Delegate to canonical create_transaction.
    -- This function handles:
    --   - account ownership check
    --   - bank/cash/credit_card balance or credit_used updates
    --   - audit log entry
    --   - creation_source = 'mcp' stamping
    SELECT * INTO v_txn
      FROM public.create_transaction(
        p_user_id         => p_user_id,
        p_account_id      => v_effective_account_id,
        p_type            => v_row.staged_transaction_type,
        p_amount_minor    => v_row.normalized_amount_minor,
        p_category_id     => v_effective_category_id,
        p_occurred_at     => v_effective_occurred_at,
        p_item_name       => COALESCE(v_row.item_name, v_row.normalized_merchant),
        p_merchant        => v_row.normalized_merchant,
        p_description     => v_row.transaction_description,
        p_actor           => p_actor,
        p_creation_source => 'mcp'
      );

    UPDATE public.import_staged_transactions
      SET created_transaction_id = v_txn.id,
          updated_at = now()
      WHERE id = v_row.id;

    v_imported_count := v_imported_count + 1;
  END LOOP;

  -- Mark batch confirmed.
  UPDATE public.import_batches SET
    status       = 'confirmed',
    confirmed_at = now(),
    updated_at   = now()
  WHERE id = p_import_batch_id
  RETURNING * INTO v_batch;

  INSERT INTO public.audit_log (user_id, actor, action, entity_type, entity_id, before, after)
  VALUES (
    p_user_id,
    p_actor,
    'confirm_mcp_import_batch',
    'import_batch',
    p_import_batch_id,
    jsonb_build_object('status', 'awaiting_review'),
    jsonb_build_object('status', 'confirmed', 'imported_count', v_imported_count)
  );

  RETURN v_batch;
END;
$$
;
REVOKE ALL ON FUNCTION public.confirm_mcp_import_batch(uuid, uuid, public.audit_actor)
  FROM public, anon
;
GRANT EXECUTE ON FUNCTION public.confirm_mcp_import_batch(uuid, uuid, public.audit_actor)
  TO authenticated, service_role
;
