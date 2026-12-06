-- Phase 4: Add nullable merchant_identity_id FK to bills, commitments, and ingestion tables.
-- All columns are nullable so existing rows are unaffected.
-- No RLS policy change needed: merchant_identity_id is readable via existing SELECT policies.

ALTER TABLE bill_definitions
  ADD COLUMN IF NOT EXISTS merchant_identity_id uuid REFERENCES merchants(id);

ALTER TABLE planned_commitments
  ADD COLUMN IF NOT EXISTS merchant_identity_id uuid REFERENCES merchants(id);

ALTER TABLE gmail_financial_candidates
  ADD COLUMN IF NOT EXISTS merchant_identity_id uuid REFERENCES merchants(id);

ALTER TABLE import_staged_transactions
  ADD COLUMN IF NOT EXISTS merchant_identity_id uuid REFERENCES merchants(id);

-- Indexes for FK lookups (consistent with merchant_identity_id index on transactions).
CREATE INDEX IF NOT EXISTS bill_definitions_merchant_identity_id_idx
  ON bill_definitions(merchant_identity_id) WHERE merchant_identity_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS planned_commitments_merchant_identity_id_idx
  ON planned_commitments(merchant_identity_id) WHERE merchant_identity_id IS NOT NULL;

-- Extend create_bill RPC to accept merchant_identity_id atomically.
-- Drop the 7-param overload first so CREATE OR REPLACE replaces it cleanly.
-- All existing callers work unchanged because p_merchant_identity_id defaults to NULL.
DROP FUNCTION IF EXISTS create_bill(uuid, text, recurrence_interval, bigint, uuid, date, audit_actor);
CREATE OR REPLACE FUNCTION create_bill(
  p_user_id uuid,
  p_merchant_pattern text,
  p_recurrence_interval recurrence_interval,
  p_expected_amount_minor bigint default null,
  p_category_id uuid default null,
  p_initial_expected_date date default null,
  p_actor audit_actor default 'web',
  p_merchant_identity_id uuid default null
) returns bill_definitions
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_bill bill_definitions;
begin
  if p_user_id <> auth.uid() then
    raise exception 'not_authorized';
  end if;

  insert into bill_definitions (
    user_id, merchant_pattern, expected_amount_minor, recurrence_interval,
    category_id, detection_source, merchant_identity_id
  ) values (
    p_user_id, p_merchant_pattern, p_expected_amount_minor, p_recurrence_interval,
    p_category_id, 'manual', p_merchant_identity_id
  ) returning * into v_bill;

  if p_initial_expected_date is not null then
    insert into bill_predictions (
      bill_definition_id, user_id, expected_date, expected_amount_minor, status
    ) values (
      v_bill.id, p_user_id, p_initial_expected_date, p_expected_amount_minor, 'open'
    );
  end if;

  insert into audit_log (user_id, actor, action, entity_type, entity_id, before, after)
  values (
    p_user_id, p_actor, 'create_bill', 'bill_definition', v_bill.id,
    null,
    jsonb_build_object(
      'merchant_pattern', p_merchant_pattern,
      'recurrence_interval', p_recurrence_interval,
      'initial_expected_date', p_initial_expected_date
    )
  );

  return v_bill;
end;
$$;

-- Re-grant after replace (grants are not preserved by CREATE OR REPLACE).
REVOKE EXECUTE ON FUNCTION create_bill(uuid, text, recurrence_interval, bigint, uuid, date, audit_actor, uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION create_bill(uuid, text, recurrence_interval, bigint, uuid, date, audit_actor, uuid) TO authenticated, service_role;
