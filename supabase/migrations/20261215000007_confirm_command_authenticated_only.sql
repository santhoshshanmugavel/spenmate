-- Phase E4-C: authenticated-user-only confirmation (Option 1).
--
-- Invariant: only a genuine authenticated user session may confirm a
-- consequential proposal. MCP / service-role / anon / callers supplying an
-- arbitrary p_user_id cannot confirm.
--
-- 1. Revoke EXECUTE on the public confirmation RPC from service_role. The
--    authenticated web path uses the user-scoped client, so it keeps EXECUTE.
--    MCP uses a service-role client and is therefore structurally unable to
--    confirm. anon already lacks EXECUTE.
-- 2. Tighten confirm_command_pre_refund's identity check from the NULL-tolerant
--    `p_user_id <> auth.uid()` to a strict NULL-safe check (defense in depth;
--    confirm_command_pre_settlement already uses IS DISTINCT FROM).
--
-- p_actor remains caller-supplied and is NOT treated as proof of authorization.
--
-- Rollback:
--   grant execute on function public.confirm_command(uuid,uuid,audit_actor) to service_role;
--   -- restore confirm_command_pre_refund from 20261215000001 / 20261213003000.

revoke execute on function public.confirm_command(uuid, uuid, audit_actor) from service_role;

do $migration$
declare
  original    text;
  old_line    text := 'if p_user_id <> auth.uid() then';
  new_line    text := 'if auth.uid() is null or p_user_id is distinct from auth.uid() then';
begin
  original := pg_get_functiondef('public.confirm_command_pre_refund(uuid,uuid,public.audit_actor)'::regprocedure);
  if strpos(original, 'auth.uid() is null or p_user_id is distinct from auth.uid()') > 0 then
    raise exception 'confirm_command_pre_refund_already_strict';
  end if;
  if strpos(original, old_line) = 0 then
    raise exception 'confirm_command_pre_refund_auth_line_not_found -- cannot apply safely';
  end if;
  execute replace(original, old_line, new_line);
end
$migration$;
