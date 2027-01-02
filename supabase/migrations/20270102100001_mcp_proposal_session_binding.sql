-- MCP proposal hardening: bind every proposal to the session that created it,
-- record the outcome of app-executed MCP actions, and tighten the in-chat
-- executor introduced by 20270101000003/000004.
--
-- DEPLOY ORDER: apply before the web app that writes mcp_session_id.
--
-- ROLLBACK (order matters; roll the web app back first)
--   1. Re-create approve_mcp_transfer and confirm_approved_mcp_transfer without
--      the mcp_session_id check added below. They read the column, so dropping it
--      first breaks every MCP transfer.
--   2. revoke execute on function public.confirm_mcp_command_service(uuid, uuid, uuid, audit_actor) from service_role;
--      (the 20270101000004 version has no session binding; don't restore it).
--   3. alter table public.pending_confirmations drop column mcp_session_id, drop column execution_result;

alter table public.pending_confirmations
  add column if not exists mcp_session_id uuid references public.mcp_sessions(id) on delete set null,
  add column if not exists execution_result jsonb;

-- Service-role only. The MCP server calls this solely after the MCP client has
-- collected the user's approval through elicitation (see
-- apps/mcp-server/src/tools/consent.ts).
create or replace function public.confirm_mcp_command_service(
  p_user_id         uuid,
  p_session_id      uuid,
  p_confirmation_id uuid,
  p_actor           audit_actor default 'mcp'::audit_actor
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_confirmation public.pending_confirmations;
  v_payload      jsonb;
  v_transaction  public.transactions;
  v_use_itemized boolean := false;
begin
  -- The session must be this user's, live, and allowed to write right now.
  perform 1 from public.mcp_sessions
    where id = p_session_id
      and user_id = p_user_id
      and revoked_at is null
      and (expires_at is null or expires_at > now())
      and 'write' = any (scopes::text[])
    for share;
  if not found then raise exception 'not_authorized'; end if;

  -- Only the session that proposed an action may execute it.
  select * into v_confirmation from public.pending_confirmations
    where id = p_confirmation_id
      and user_id = p_user_id
      and source = 'mcp'
      and mcp_session_id = p_session_id
      and status = 'pending';
  if not found then raise exception 'confirmation_not_found'; end if;

  -- These have their own web-only approval flows.
  -- Budget types are guarded here (SQL second layer) to match the webOnly guard in consent.ts.
  if v_confirmation.command_type in (
       'transfer', 'reverseRefund', 'updateProfile', 'updatePrivacyMode', 'revokeMcpSession',
       'createBudget', 'updateBudget', 'deleteBudget', 'deleteBudgetAndUpcoming'
     )
     or v_confirmation.command_type like 'mcpAction:%' then
    raise exception 'mcp_confirmation_not_allowed';
  end if;

  perform set_config('request.jwt.claim.sub', p_user_id::text, true);
  v_payload := v_confirmation.payload;

  if v_confirmation.command_type = 'createItemizedTransaction' then
    v_use_itemized := true;
  elsif v_confirmation.command_type = 'updateTransaction' and jsonb_typeof(v_payload->'items') = 'array' then
    v_use_itemized := true;
  elsif v_confirmation.command_type = 'deleteTransaction' and (v_payload->>'transactionId') is not null then
    select * into v_transaction from public.transactions
      where id = (v_payload->>'transactionId')::uuid and user_id = p_user_id and deleted_at is null;
    if found then
      if v_transaction.refund_event_id is not null then
        return public.confirm_refund_transaction_delete(p_user_id, p_confirmation_id, p_actor);
      end if;
      v_use_itemized := v_transaction.is_itemized or v_transaction.refund_of_item_id is not null;
    end if;
  end if;

  if v_use_itemized then
    return public.confirm_itemized_transaction(p_user_id, p_confirmation_id, p_actor);
  end if;
  return public.confirm_command_pre_refund(p_user_id, p_confirmation_id, p_actor);
end;
$$;

revoke all on function public.confirm_mcp_command_service(uuid, uuid, uuid, audit_actor) from public, anon, authenticated;
grant execute on function public.confirm_mcp_command_service(uuid, uuid, uuid, audit_actor) to service_role;

-- A transfer can only be approved and executed under the session that proposed
-- it. Proposals stored before this column existed have no session and keep the
-- old behaviour until they expire (10 minutes).
do $migration$
declare
  target record;
  def    text;
  patched int := 0;
  marker constant text := $m$if not found then raise exception 'confirmation_not_found'; end if;$m$;
begin
  for target in
    select p.oid, p.proname from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname in ('approve_mcp_transfer', 'confirm_approved_mcp_transfer')
  loop
    def := pg_get_functiondef(target.oid);
    if strpos(def, marker) = 0 then
      raise exception 'session check anchor not found in % -- not applying', target.proname;
    end if;
    execute replace(def, marker, marker || $c$
  if v_proposal.mcp_session_id is not null and v_proposal.mcp_session_id is distinct from p_session_id then
    raise exception 'mcp_session_not_authorized';
  end if;$c$);
    patched := patched + 1;
  end loop;
  if patched <> 2 then
    raise exception 'expected 2 transfer approval functions, found % -- not applying', patched;
  end if;
end
$migration$;
