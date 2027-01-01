-- Permit the already-validated, server-only transaction patch RPC to delegate
-- complete itemized replacement to the canonical atomic itemized writer.
--
-- Direct service_role execution of the broad legacy writer remains revoked.
-- The security-definer patch wrapper is the sole API path and enforces both
-- JWT/database role agreement and the audit actor allowlist before delegation.
--
-- Rollback: restore the original authenticated-only guard from
-- 20261220000003_confirm_rpc_authenticated_attribution.sql and re-grant
-- EXECUTE to service_role only if the legacy service-role grant is still
-- intentionally required (it was ineffective while the authenticated-only
-- guard was in place).
DO $migration$
DECLARE
  v_signature regprocedure :=
    'public.update_itemized_transaction(uuid,uuid,uuid,bigint,text,text,text,timestamp with time zone,jsonb,public.audit_actor)'::regprocedure;
  v_definition text;
  v_guard text :=
    'if auth.uid() is null or p_user_id is distinct from auth.uid() then raise exception ''not_authorized''; end if;';
  v_replacement text :=
    'if p_user_id is distinct from auth.uid() and not (auth.role() = ''service_role'' and current_setting(''role'', true) = ''service_role'') then raise exception ''not_authorized''; end if;';
  v_count integer;
BEGIN
  v_definition := pg_get_functiondef(v_signature);
  v_count := (
    length(v_definition) - length(replace(v_definition, v_guard, ''))
  ) / length(v_guard);
  IF v_count <> 1 THEN
    RAISE EXCEPTION
      'update_itemized_transaction authorization guard drifted: expected exactly one match, found %',
      v_count;
  END IF;
  EXECUTE replace(v_definition, v_guard, v_replacement);
END;
$migration$;

-- Keep direct service-role callers out of the broad writer. The patch wrapper
-- executes it as its postgres owner after validating service_role itself.
REVOKE EXECUTE ON FUNCTION public.update_itemized_transaction(
  uuid, uuid, uuid, bigint, text, text, text, timestamptz, jsonb, public.audit_actor
) FROM service_role;
