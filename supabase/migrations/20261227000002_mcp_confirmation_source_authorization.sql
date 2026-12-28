-- MCP confirmation source authorization bypass.
--
-- ROOT CAUSE (independently re-verified against the live migration history,
-- not taken on narrative alone):
--
-- `pending_confirmations.source` is a NOT NULL `confirmation_source` enum
-- (supabase/migrations/20260825043722_extensions_and_enums.sql:24, values
-- 'web','spensa','mcp', plus 'gmail' added later by
-- 20260904000001_gmail_ingestion.sql:27; column definition at
-- 20260825043723_core_tables.sql:274). Every pending_confirmations row is
-- written only through `proposeConfirmation` /
-- `packages/domain/application/src/commands/confirmation.ts`'s
-- `proposeCommand`, which treats `source` as a required, never-defaulted
-- argument -- there is no legacy or default-value path that could have
-- produced a row with a sentinel or unrecognized source. Because this is a
-- native Postgres enum (not text), no insert can ever smuggle a value
-- outside {'web','spensa','mcp','gmail'} past the type system -- there is no
-- legacy-row or cast-bypass ambiguity to account for here.
--
-- `confirm_command_pre_refund` (current body installed by
-- 20261226000001_fix_mcp_createaccount_identity_bypass.sql) is the terminal
-- dispatcher for most command types, but it NEVER reads
-- `v_confirmation.source` anywhere in its ~700-line case dispatch. `p_actor`
-- is used only for `audit_log` attribution, never as an authorization gate.
--
-- Two different command types reach two different places, and the fix must
-- go in both:
--
--   * `updateProfile` / `updatePrivacyMode`: `confirm_command` (live body
--     installed by 20261210130000_lockdown_refund_cc_definer_routines.sql,
--     the LAST migration anywhere that redefines `confirm_command` itself --
--     reconfirmed by grepping every migration after it for any further
--     `create or replace function ... confirm_command(` or rename, see this
--     migration's own DO-block guard below) delegates anything that is not
--     'transfer' and not one of its 7 inline refund-type branches to
--     `confirm_command_pre_settlement`, which in turn delegates anything
--     that is not one of the original 4 refund types to
--     `confirm_command_pre_refund`. `updateProfile`/`updatePrivacyMode`
--     genuinely reach `confirm_command_pre_refund`'s case dispatch, so the
--     fix for these two belongs there.
--
--   * `transfer`: `confirm_command` intercepts `command_type = 'transfer'`
--     INLINE, at the very top of its own body (its own comment explains why:
--     "The current legacy delegate contains a stale create_transfer() call.
--     Handle transfer proposals here through the canonical transfer RPC,
--     which also performs card-payment allocation atomically."). It calls
--     `public.transfer(...)` directly and returns -- it NEVER reaches
--     `confirm_command_pre_settlement` or `confirm_command_pre_refund` for a
--     transfer. `confirm_command_pre_refund`'s own 'transfer' case branch
--     (still present, still calling the stale `create_transfer()`) is DEAD
--     CODE for this purpose under every migration since 20261210130000 --
--     patching only `confirm_command_pre_refund` would have had ZERO effect
--     on the transfer bypass. The fix for 'transfer' belongs inside
--     `confirm_command`'s own inline transfer branch, before it calls
--     `public.transfer(...)`.
--
-- Why this matters: `confirm_command` is EXECUTE-granted to `authenticated`
-- (service_role's grant was revoked by
-- 20261215000007_confirm_command_authenticated_only.sql, but authenticated
-- was not touched), so a user's own JWT can call it directly via PostgREST
-- RPC today -- this is not a hypothetical internal-only call path. The
-- dedicated, correctly-hardened MCP transfer flow
-- (`approve_mcp_transfer` + `confirm_approved_mcp_transfer`, both added by
-- 20261210130000) is a COMPLETELY SEPARATE pair of functions that never
-- calls `confirm_command` or `confirm_command_pre_refund` and is not
-- touched by this migration (verified by inspection: neither DO block
-- below references either function). That dedicated pair independently
-- checks `source <> 'mcp' or command_type <> 'transfer'`, session binding,
-- a 5-minute approval window, a payload-unchanged check, and a Privacy Mode
-- block -- none of which the generic `confirm_command` path has ever had for
-- 'transfer'.
--
-- The matching application-layer bug (packages/domain/application/src/
-- commands/confirmation.ts's `confirmCommand`): its MCP-specific gates for
-- budget/'updateProfile'/'updatePrivacyMode'/'transfer' only run
-- `if (actor === "mcp")`, but the only production caller,
-- `apps/web/app/spensa/actions.ts`'s `confirmCommandAction`, always passes
-- `actor: "spensa"` regardless of the stored proposal's own `source` --
-- already reproduced by the "BYPASS" tests in that package's
-- confirmation.test.ts. This migration is the database-layer backstop for
-- that gap; it does not replace the TS-layer fix (tracked separately).
--
-- MCP refund-type reachability (independently checked against
-- apps/mcp-server/src/tools/writeTools.ts, not assumed): MCP never proposes
-- 'recordRefund', 'deleteRefundEvent', 'updateRefundEvent', or
-- 'transitionRefund' -- no tool in that file constructs any of those four
-- command types. It DOES propose 'reverseRefund' (proposeDeleteTransaction's
-- linked-refund branch), a fifth, related refund type that `confirm_command`
-- also handles inline (its 7-type refund list), but neither TS nor SQL
-- today applies any MCP-specific restriction to 'reverseRefund' regardless
-- of actor/source -- there is no asymmetric gate being bypassed for it, so
-- it is out of scope for this fix. No additional check is added to
-- `confirm_command`'s refund-type branches or to
-- `confirm_command_pre_settlement` for this reason.
--
-- This migration uses the same runtime pg_get_functiondef/strpos/splice
-- pattern as 20261213003000, 20261215000001, and 20261215000007 (all of
-- which already patch `confirm_command_pre_refund` this way) rather than a
-- hand-retyped `CREATE OR REPLACE FUNCTION` body: it composes correctly with
-- those prior migrations, it operates on the function's actual live
-- definition rather than a manually copied ~700-line snapshot, and it fails
-- loudly (RAISE EXCEPTION) if that live definition does not match what this
-- migration expects, instead of silently applying an incorrect patch -- the
-- standing engagement rule that this migration cannot be applied or tested
-- locally (Docker/local Supabase unavailable) makes that self-verification
-- more important here, not less.
--
-- NOT APPLIED: this migration has not been run against any database, local
-- or production. See the accompanying pgTAP test file
-- supabase/tests/mcp_confirmation_source_authorization.sql, which also has
-- not been executed for the same reason.
--
-- Rollback:
--   -- restore confirm_command and confirm_command_pre_refund from their
--   -- prior definitions in 20261210130000_lockdown_refund_cc_definer_routines.sql
--   -- and 20261226000001_fix_mcp_createaccount_identity_bypass.sql
--   -- respectively (Postgres does not version function bodies; the pre-image
--   -- is these two source files, not something this migration can restore
--   -- mechanically).

-- 1. confirm_command: reject an MCP-sourced 'transfer' proposal BEFORE it
--    calls public.transfer(), while the proposal is still 'pending' (not yet
--    marked 'confirmed') so the legitimate dedicated approve_mcp_transfer /
--    confirm_approved_mcp_transfer flow remains usable afterwards.
DO $migration$
DECLARE
  original   text;
  marker     text;
  marker_pos integer;
BEGIN
  original := pg_get_functiondef(
    'public.confirm_command(uuid,uuid,public.audit_actor)'::regprocedure
  );

  IF strpos(original, 'mcp_confirmation_requires_dedicated_approval') > 0 THEN
    RAISE EXCEPTION 'confirm_command_already_modified -- mcp transfer source check already present';
  END IF;

  marker := $marker$    select jsonb_build_object(
      'fromTransaction', to_jsonb(payment.from_leg),
$marker$;

  marker_pos := strpos(original, marker);
  IF marker_pos = 0 THEN
    RAISE EXCEPTION 'confirm_command_transfer_branch_marker_not_found -- cannot apply migration safely';
  END IF;

  EXECUTE left(original, marker_pos - 1)
    || $insert$    if proposal.source = 'mcp' then
      raise exception 'mcp_confirmation_requires_dedicated_approval';
    end if;

$insert$
    || substring(original FROM marker_pos);
END
$migration$;

-- 2. confirm_command_pre_refund: reject an MCP-sourced 'updateProfile' or
--    'updatePrivacyMode' proposal immediately after the status/expiry
--    checks, before the row is marked 'confirmed' and before the `case
--    v_confirmation.command_type` dispatch begins. Also guards 'transfer'
--    here too even though that branch is unreachable for transfers via the
--    live confirm_command (see header) -- defense-in-depth in case a future
--    change ever removes confirm_command's own inline transfer
--    short-circuit and starts delegating transfers down this chain again.
DO $migration$
DECLARE
  original   text;
  marker     text;
  marker_pos integer;
BEGIN
  original := pg_get_functiondef(
    'public.confirm_command_pre_refund(uuid,uuid,public.audit_actor)'::regprocedure
  );

  IF strpos(original, 'mcp_confirmation_requires_dedicated_approval') > 0
     OR strpos(original, 'mcp_confirmation_not_allowed') > 0 THEN
    RAISE EXCEPTION 'confirm_command_pre_refund_already_modified -- mcp source check already present';
  END IF;

  marker := $marker$  update pending_confirmations
    set status = 'confirmed', confirmed_at = now()
    where id = p_confirmation_id;
$marker$;

  marker_pos := strpos(original, marker);
  IF marker_pos = 0 THEN
    RAISE EXCEPTION 'confirm_command_pre_refund_confirm_marker_not_found -- cannot apply migration safely';
  END IF;

  EXECUTE left(original, marker_pos - 1)
    || $insert$  if v_confirmation.command_type = 'transfer' and v_confirmation.source = 'mcp' then
    raise exception 'mcp_confirmation_requires_dedicated_approval';
  end if;

  if v_confirmation.command_type in ('updateProfile', 'updatePrivacyMode') and v_confirmation.source = 'mcp' then
    raise exception 'mcp_confirmation_not_allowed';
  end if;

$insert$
    || substring(original FROM marker_pos);
END
$migration$;
