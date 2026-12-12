-- Resolve merchant identity in the atomic confirmation transaction too:
-- proposals can be old or created by clients other than the current MCP server.
CREATE OR REPLACE FUNCTION public.commitment_merchant_identity(
  p_user_id uuid, p_payload jsonb, p_existing_id uuid, p_existing_name text
) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE selected_id uuid;
BEGIN
  IF auth.uid() IS DISTINCT FROM p_user_id
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  IF p_payload ? 'merchantIdentityId' THEN
    selected_id := (p_payload->>'merchantIdentityId')::uuid;
    IF selected_id IS NULL THEN RETURN NULL; END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.merchants
      WHERE id = selected_id AND (user_id IS NULL OR user_id = p_user_id)
    ) THEN
      RAISE EXCEPTION 'merchant_not_found' USING ERRCODE = '42501';
    END IF;
    RETURN selected_id;
  END IF;
  IF p_existing_id IS NOT NULL THEN RETURN p_existing_id; END IF;
  RETURN public.resolve_merchant_identity(p_user_id,
    regexp_replace(coalesce(p_payload->>'name', p_existing_name),
      '[[:space:]]*[-–][[:space:]]*[^[:space:]]+@[^[:space:]]+[[:space:]]*$', '', 'i'));
END;
$$;
REVOKE ALL ON FUNCTION public.commitment_merchant_identity(uuid,jsonb,uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.commitment_merchant_identity(uuid,jsonb,uuid,text) TO authenticated, service_role;

-- Patch ONLY the active legacy delegate's two commitment branches.
-- Guard the known source shape; fail closed rather than replace unrelated RPCs.
DO $$
DECLARE
  original text;
  create_start integer;
  update_start integer;
  delete_start integer;
  occurrence_start integer;
  create_branch text;
  create_insert text;
  create_occurrence text;
  update_branch text;
BEGIN
  original := pg_get_functiondef('public.confirm_command_pre_refund(uuid,uuid,public.audit_actor)'::regprocedure);
  create_start := strpos(original, 'when ''createCommitment'' then');
  update_start := strpos(original, 'when ''updateCommitment'' then');
  delete_start := strpos(original, 'when ''deleteCommitment'' then');
  IF create_start = 0 OR update_start <= create_start OR delete_start <= update_start THEN
    RAISE EXCEPTION 'unexpected_commitment_confirmation_delegate';
  END IF;
  create_branch := substring(original FROM create_start FOR update_start-create_start);
  update_branch := substring(original FROM update_start FOR delete_start-update_start);
  IF strpos(create_branch, 'merchant_identity_id') > 0
     OR strpos(update_branch, 'merchant_identity_id') > 0 THEN
    RAISE EXCEPTION 'commitment_confirmation_already_modified';
  END IF;
  occurrence_start := strpos(create_branch, '      insert into planned_commitment_occurrences');
  IF occurrence_start = 0
     OR strpos(create_branch, 'user_id, name, category_id') = 0
     OR strpos(create_branch, 'already_reserved_minor, tenure_type') = 0
     OR strpos(update_branch, '      update planned_commitments set') = 0 THEN
    RAISE EXCEPTION 'unexpected_commitment_confirmation_source';
  END IF;
  create_insert := left(create_branch, occurrence_start-1);
  create_occurrence := substring(create_branch FROM occurrence_start);
  create_insert := replace(create_insert, 'user_id, name, category_id',
    'user_id, name, merchant_identity_id, category_id');
  create_insert := replace(create_insert, 'v_payload->>''name'',',
    'v_payload->>''name'', public.commitment_merchant_identity(p_user_id, v_payload, null, null),');
  -- Existing delegate predates the current commitment schema. This field only
  -- belongs to the occurrence; the RPC's unchanged occurrence insert keeps it.
  create_insert := replace(create_insert, 'already_reserved_minor, tenure_type', 'tenure_type');
  create_insert := replace(create_insert,
    '        coalesce((v_payload->>''alreadyReservedMinor'')::bigint, 0),' || E'\n', '');
  create_insert := replace(create_insert, '::tenure_type', '::commitment_tenure_type');
  create_insert := replace(create_insert, '''ongoing''', '''none''');
  update_branch := replace(update_branch, '      update planned_commitments set',
    '      update planned_commitments set' || E'\n' ||
    '        merchant_identity_id = public.commitment_merchant_identity(p_user_id, v_payload, merchant_identity_id, name),');
  update_branch := replace(update_branch, '::tenure_type', '::commitment_tenure_type');
  EXECUTE left(original, create_start-1) || create_insert || create_occurrence ||
    update_branch || substring(original FROM delete_start);
END;
$$;
-- Rollback: restore the prior confirm_command_pre_refund definition first, then
-- drop commitment_merchant_identity. Never delete commitment rows for rollback.
