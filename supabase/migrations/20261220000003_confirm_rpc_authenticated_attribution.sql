-- C3 remediation: a confirmation RPC must be attributable to a verified
-- authenticated user. A service-role credential alone never proves that a user
-- confirmed a financial action; caller-supplied actor labels and JWT-subject
-- impersonation are not authorization.
--
-- Functions patched (each keeps its body, ownership and command-state checks;
-- only the identity guard changes):
--   confirm_import_batch              - 'p_user_id <> auth.uid()' is NULL-tolerant,
--                                       so a service-role caller (auth.uid() NULL) passed.
--   confirm_itemized_transaction      - the identity check was skipped when auth.uid() was NULL.
--   confirm_epfo_passbook_batch       - p_actor in ('system','mcp','spensa') bypassed the
--                                       identity check (even for authenticated callers).
--   confirm_refund_transaction_delete - the service-role branch impersonated the user via
--                                       request.jwt.claim.sub; with the strict guard that
--                                       branch is unreachable.
--   confirm_cc_smart_save             - the request.jwt.claims role decided whether identity
--                                       was checked at all.
--   create/update/delete_itemized_transaction, delete_item_refund, record_item_refund
--                                     - the underlying mutation helpers used the same
--                                       NULL-tolerant guard, so the writes behind the
--                                       confirmation boundary stayed service-role executable.
--
-- NOT changed: confirm_approved_mcp_transfer (the approved MCP path: service_role only, and it
-- verifies the write session, the human approval row, payload equality and expiry) and the
-- already-revoked confirm_command / transfer paths. service_role grants are intentionally left
-- in place (not blanket-revoked); the guards deny them at the authorization boundary.
--
-- Every patch fails closed when the expected source text is absent, and asserts
-- exactly one match so a duplicated snippet cannot be silently replaced twice.
--
-- Rollback: restore each function from its defining migration:
--   confirm_import_batch              20260909000002
--   confirm_itemized_transaction      20261211000001
--   confirm_epfo_passbook_batch       20261006000002
--   confirm_refund_transaction_delete 20261212230001
--   confirm_cc_smart_save             20261122000011
--   itemized/refund helpers           20261211000001

-- 1. confirm_import_batch
do $migration$
declare
  v_def text;
  v_snippet text := 'p_user_id <> auth.uid()';
  v_repl    text := 'auth.uid() is null or p_user_id is distinct from auth.uid()';
  v_count int;
begin
  v_def := pg_get_functiondef('public.confirm_import_batch(uuid,uuid,public.audit_actor)'::regprocedure);
  v_count := (length(v_def) - length(replace(v_def, v_snippet, ''))) / length(v_snippet);
  if v_count <> 1 then
    raise exception 'confirm_import_batch: expected exactly 1 authorization source, found %', v_count;
  end if;
  execute replace(v_def, v_snippet, v_repl);
end $migration$;

-- 2. confirm_itemized_transaction
do $migration$
declare
  v_def text;
  v_snippet text := 'auth.uid() is not null and p_user_id <> auth.uid()';
  v_repl    text := 'auth.uid() is null or p_user_id is distinct from auth.uid()';
  v_count int;
begin
  v_def := pg_get_functiondef('public.confirm_itemized_transaction(uuid,uuid,public.audit_actor)'::regprocedure);
  v_count := (length(v_def) - length(replace(v_def, v_snippet, ''))) / length(v_snippet);
  if v_count <> 1 then
    raise exception 'confirm_itemized_transaction: expected exactly 1 authorization source, found %', v_count;
  end if;
  execute replace(v_def, v_snippet, v_repl);
end $migration$;

-- 3. confirm_epfo_passbook_batch (regexp: production and branch variants format
--    the condition differently)
do $migration$
declare
  v_def text;
  v_pattern text := 'p_user_id is distinct from auth\.uid\(\)\s+and p_actor not in \(''system'', ''mcp'', ''spensa''\)';
  v_repl    text := 'auth.uid() is null or p_user_id is distinct from auth.uid()';
  v_count int;
begin
  v_def := pg_get_functiondef('public.confirm_epfo_passbook_batch(uuid,uuid,uuid,public.audit_actor)'::regprocedure);
  select count(*) into v_count from regexp_matches(v_def, v_pattern, 'g');
  if v_count <> 1 then
    raise exception 'confirm_epfo_passbook_batch: expected exactly 1 authorization source, found %', v_count;
  end if;
  execute regexp_replace(v_def, v_pattern, v_repl);
end $migration$;

-- 4. confirm_refund_transaction_delete
do $migration$
declare
  v_def text;
  v_snippet text := 'auth.uid() is distinct from p_user_id and auth.role() is distinct from ''service_role''';
  v_repl    text := 'auth.uid() is null or p_user_id is distinct from auth.uid()';
  v_count int;
begin
  v_def := pg_get_functiondef('public.confirm_refund_transaction_delete(uuid,uuid,public.audit_actor)'::regprocedure);
  v_count := (length(v_def) - length(replace(v_def, v_snippet, ''))) / length(v_snippet);
  if v_count <> 1 then
    raise exception 'confirm_refund_transaction_delete: expected exactly 1 authorization source, found %', v_count;
  end if;
  execute replace(v_def, v_snippet, v_repl);
end $migration$;

-- 5. confirm_cc_smart_save: add the strict identity guard immediately after the
--    caller-role read, so the role branch can no longer skip identity checks.
do $migration$
declare
  v_def text;
  v_snippet text := 'v_caller_role := coalesce(current_setting(''request.jwt.claims'', true)::jsonb->>''role'', '''');';
  v_repl    text := v_snippet || ' if auth.uid() is null or p_user_id is distinct from auth.uid() then raise exception ''not_authorized'' using errcode = ''P0000''; end if;';
  v_count int;
begin
  v_def := pg_get_functiondef('public.confirm_cc_smart_save(uuid,uuid,uuid,text)'::regprocedure);
  v_count := (length(v_def) - length(replace(v_def, v_snippet, ''))) / length(v_snippet);
  if v_count <> 1 then
    raise exception 'confirm_cc_smart_save: expected exactly 1 authorization source, found %', v_count;
  end if;
  execute replace(v_def, v_snippet, v_repl);
end $migration$;

-- 6. Itemized/refund mutation helpers: close the writes behind the boundary.
do $migration$
declare
  v_sig text;
  v_def text;
  v_snippet text := 'auth.uid() is not null and p_user_id <> auth.uid()';
  v_repl    text := 'auth.uid() is null or p_user_id is distinct from auth.uid()';
  v_count int;
begin
  foreach v_sig in array array[
    'public.create_itemized_transaction(uuid,uuid,bigint,text,text,text,timestamp with time zone,jsonb,public.audit_actor)',
    'public.update_itemized_transaction(uuid,uuid,uuid,bigint,text,text,text,timestamp with time zone,jsonb,public.audit_actor)',
    'public.delete_itemized_transaction(uuid,uuid,public.audit_actor)',
    'public.delete_item_refund(uuid,uuid,public.audit_actor)',
    'public.record_item_refund(uuid,uuid,uuid,uuid,bigint,timestamp with time zone,text,public.audit_actor)'
  ] loop
    v_def := pg_get_functiondef(v_sig::regprocedure);
    v_count := (length(v_def) - length(replace(v_def, v_snippet, ''))) / length(v_snippet);
    if v_count <> 1 then
      raise exception '%: expected exactly 1 authorization source, found %', v_sig, v_count;
    end if;
    execute replace(v_def, v_snippet, v_repl);
  end loop;
end $migration$;
