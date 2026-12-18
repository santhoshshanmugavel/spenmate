-- A2b1: MCP approval hardening.
--
-- An MCP token identifies a session, never a human approval. This migration
-- makes that binding structural:
--   * pending_confirmations records the MCP session that proposed an action;
--   * mcp_approvals stores the exact payload a signed-in user approved;
--   * mint_mcp_approval is the only way to create an approval (authenticated,
--     owner-scoped, session-scoped, privacy fail-closed);
--   * execute_mcp_approval is the only generic executor (service_role only,
--     locked against the stored approval, never re-runs a confirmed proposal);
--   * pending_confirmations becomes append-only for every role except
--     postgres (definer functions) and the one existing RLS cancel path
--     (authenticated: pending -> cancelled).
--
-- Rollback: drop the two triggers and their functions, drop execute_mcp_approval,
-- mint_mcp_approval, cancel_mcp_proposal, mcp_approvable_command_types,
-- mcp_confirmation_executor, drop table mcp_approvals, drop column
-- pending_confirmations.session_id, re-grant DELETE on pending_confirmations to
-- service_role/anon, and re-grant execute on confirm_command /
-- confirm_itemized_transaction / confirm_refund_transaction_delete to service_role.

-- ============================================================
-- 1. The proposing MCP session is part of the proposal
-- ============================================================
alter table public.pending_confirmations
  add column session_id uuid references public.mcp_sessions(id) on delete set null;
create index pending_confirmations_session_id_idx
  on public.pending_confirmations (session_id);

comment on column public.pending_confirmations.session_id is
  'MCP session accountable for an MCP-originated proposal. Nullable only for non-MCP rows; mint_mcp_approval rejects null.';

-- ============================================================
-- 2. Human approvals (payload-bound, single-use)
-- ============================================================
create table public.mcp_approvals (
  confirmation_id uuid primary key
    references public.pending_confirmations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id uuid not null references public.mcp_sessions(id) on delete cascade,
  approved_payload jsonb not null,
  command_type text not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  result jsonb,
  created_at timestamptz not null default now()
);
comment on table public.mcp_approvals is
  'A signed-in human approval of one exact MCP proposal payload. Written only by mint_mcp_approval; consumed only by execute_mcp_approval.';
alter table public.mcp_approvals enable row level security;
-- No policies: deny all. Only SECURITY DEFINER functions touch this table.
revoke all on public.mcp_approvals from public, anon, authenticated, service_role;

-- ============================================================
-- 3. pending_confirmations is immutable except the existing web cancel path
-- ============================================================
create function public.guard_pending_confirmation_update()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  -- SECURITY DEFINER functions (confirm_command and friends) run as their
  -- owner. The migration/cron role is trusted.
  if current_user = 'postgres' then
    return new;
  end if;

  -- The one direct client write that exists today: cancelConfirmation() in the
  -- web app (RLS-scoped update setting status and cancelled_at). It may only
  -- move pending -> cancelled and change nothing else.
  if current_user = 'authenticated' then
    if new.status = 'cancelled'
       and old.status = 'pending'
       and new.cancelled_at is not null
       and new.id = old.id
       and new.user_id = old.user_id
       and new.source = old.source
       and new.command_type = old.command_type
       and new.payload is not distinct from old.payload
       and new.preview is not distinct from old.preview
       and new.session_id is not distinct from old.session_id
       and new.expires_at is not distinct from old.expires_at
       and new.created_at is not distinct from old.created_at
       and new.confirmed_at is not distinct from old.confirmed_at
    then
      return new;
    end if;
  end if;

  -- service_role, anon, and anything else: MCP's service role can never
  -- mutate a proposal (confirm/cancel/expire/rebind). Definer executors above
  -- are the only path.
  raise exception 'pending_confirmation_immutable' using errcode = '42501';
end;
$$;
create trigger guard_pending_confirmation_update
  before update on public.pending_confirmations
  for each row execute function public.guard_pending_confirmation_update();
revoke all on function public.guard_pending_confirmation_update()
  from public, anon, authenticated, service_role;

-- ============================================================
-- 4. Owner-scoped cancellation for MCP proposals
-- ============================================================
create function public.cancel_mcp_proposal(p_confirmation_id uuid)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_proposal public.pending_confirmations;
begin
  if v_user is null then raise exception 'not_authorized'; end if;
  update public.pending_confirmations
     set status = 'cancelled', cancelled_at = now()
   where id = p_confirmation_id
     and user_id = v_user
     and source = 'mcp'
     and status = 'pending'
  returning * into v_proposal;
  if not found then raise exception 'confirmation_not_pending'; end if;
  return jsonb_build_object('cancelled', true, 'confirmationId', v_proposal.id);
end;
$$;
revoke all on function public.cancel_mcp_proposal(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.cancel_mcp_proposal(uuid) to authenticated;

-- ============================================================
-- 5. Command types a human may approve for MCP execution
-- ============================================================
-- Exactly CONFIRMATION_COMMAND_TYPES (packages/validation/src/ai.ts:181)
-- minus the types MCP must never execute through the generic approval path:
--   transfer, createBudget, updateBudget, deleteBudget, deleteBudgetAndUpcoming,
--   updatePrivacyMode, revokeMcpSession, acceptGmailCandidate, rejectGmailCandidate
-- plus the refund-lifecycle types (recordRefund, updateRefund, deleteRefund,
-- transitionRefund, reverseRefund): confirm_command's refund branch rejects
-- service_role, and no service-role executor exists for them, so they are
-- rejected at mint rather than minted into an approval that can never run.
-- deleteTransaction stays: a refund-event delete is routed to
-- confirm_refund_transaction_delete below.
--
-- Narrowed again after execution proof (supabase/tests/mcp_command_execution.sql):
-- the following mintable types cannot execute because their confirm branch is
-- stale against the current schema:
--   createGoal, updateGoal   -> confirm branch writes goals.target_minor /
--                               icon_emoji, columns that no longer exist
--   createBill, updateBill   -> confirm branch writes bill_predictions.merchant
--                               / amount_minor, columns that no longer exist
--   updateCategory           -> confirm branch writes categories.updated_at,
--                               which does not exist
--   createGoalContributionPlan -> confirm branch assigns a uuid into jsonb
--                               ("invalid input syntax for type json")
--   createCommitment         -> confirm branch inserts
--                               planned_commitments.already_reserved_minor
--                               (absent) and casts tenure 'ongoing' (not in
--                               commitment_tenure_type)
-- Plan command types (createPlan ... setTransactionPlan) were also removed:
-- the execution suite proved no confirm branch exists for them at runtime,
-- so a minted approval could never execute. Re-add each one only together
-- with its executor branch and a passing per-type fixture.
-- Kept explicit on purpose: an added command type must be reviewed here.
create function public.mcp_approvable_command_types()
returns text[]
language sql immutable
set search_path = public, pg_temp
as $$
  select array[
    'createTransaction',
    'createItemizedTransaction',
    'addContribution',
    'markBillPaid',
    'updateTransaction',
    'deleteTransaction',
    'createAccount',
    'updateAccount',
    'archiveAccount',
    'createCategory',
    'deleteCategory',
    'archiveGoal',
    'withdrawContribution',
    'updateProfile',
    'updateGoalContributionPlan',
    'pauseGoalContributionPlan',
    'resumeGoalContributionPlan',
    'deleteGoalContributionPlan',
    'updateCommitment',
    'deleteCommitment',
    'pauseCommitment',
    'resumeCommitment',
    'reserveOccurrence',
    'skipOccurrence',
    'markOccurrencePaid'
  ]::text[]
$$;
revoke all on function public.mcp_approvable_command_types()
  from public, anon, authenticated, service_role;

-- Which confirmation executor owns this proposal? Mirrors
-- packages/domain/infra/src/pendingConfirmationsRepo.ts (callConfirmCommand):
--   * createItemizedTransaction -> confirm_itemized_transaction
--   * deleteTransaction / updateTransaction with an items array: look up the
--     target transaction; a refund-event delete -> confirm_refund_transaction_delete;
--     an itemized or item-refund transaction -> confirm_itemized_transaction
--   * everything else -> confirm_command
-- Internal routing only; revoked from every client role.
create function public.mcp_confirmation_executor(
  p_user_id uuid,
  p_command_type text,
  p_payload jsonb
) returns text
language plpgsql stable
set search_path = public, pg_temp
as $$
declare
  v_executor text := 'confirm_command';
  v_txn public.transactions;
begin
  if p_command_type = 'createItemizedTransaction' then
    return 'confirm_itemized_transaction';
  end if;
  if p_command_type = 'deleteTransaction'
     or (p_command_type = 'updateTransaction' and jsonb_typeof(p_payload->'items') = 'array') then
    if jsonb_typeof(p_payload->'transactionId') = 'string' then
      select * into v_txn
        from public.transactions
       where id::text = p_payload->>'transactionId'
         and user_id = p_user_id;
      if p_command_type = 'deleteTransaction' and v_txn.refund_event_id is not null then
        return 'confirm_refund_transaction_delete';
      end if;
      if v_txn.is_itemized or v_txn.refund_of_item_id is not null then
        v_executor := 'confirm_itemized_transaction';
      end if;
    end if;
  end if;
  return v_executor;
end;
$$;
revoke all on function public.mcp_confirmation_executor(uuid, text, jsonb)
  from public, anon, authenticated, service_role;

-- ============================================================
-- 6. Mint: authenticated human binds one exact proposal payload
-- ============================================================
create function public.mint_mcp_approval(
  p_confirmation_id uuid,
  p_expected_payload jsonb
) returns timestamptz
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_proposal public.pending_confirmations;
  v_session public.mcp_sessions;
  v_approval public.mcp_approvals;
  v_expires timestamptz;
begin
  if v_user is null then raise exception 'not_authorized'; end if;

  select * into v_proposal
    from public.pending_confirmations
   where id = p_confirmation_id and user_id = v_user
   for update;
  if not found then raise exception 'confirmation_not_found'; end if;
  if v_proposal.source <> 'mcp' or v_proposal.status <> 'pending' then
    raise exception 'confirmation_not_pending';
  end if;
  if v_proposal.expires_at <= now() then raise exception 'confirmation_expired'; end if;

  -- A nullable session is never treated as optional authorization.
  if v_proposal.session_id is null then
    raise exception 'mcp_session_required';
  end if;
  select * into v_session
    from public.mcp_sessions
   where id = v_proposal.session_id and user_id = v_user
   for share;
  if not found
     or v_session.revoked_at is not null
     or (v_session.expires_at is not null and v_session.expires_at <= now())
     or not ('write' = any (v_session.scopes)) then
    raise exception 'mcp_session_not_authorized';
  end if;

  -- Fail closed: no profile row is treated as privacy mode on.
  if coalesce(
       (select privacy_mode_enabled from public.profiles where user_id = v_user),
       true
     ) then
    raise exception 'privacy_mode_active';
  end if;

  if not (v_proposal.command_type = any (public.mcp_approvable_command_types())) then
    raise exception 'command_type_not_approvable';
  end if;
  if v_proposal.payload is distinct from p_expected_payload then
    raise exception 'proposal_changed';
  end if;

  v_expires := least(v_proposal.expires_at, now() + interval '5 minutes');
  insert into public.mcp_approvals
    (confirmation_id, user_id, session_id, approved_payload, command_type, expires_at)
  values
    (v_proposal.id, v_user, v_session.id, v_proposal.payload,
     v_proposal.command_type, v_expires)
  on conflict (confirmation_id) do nothing;

  if not found then
    select * into v_approval
      from public.mcp_approvals
     where confirmation_id = v_proposal.id
     for update;
    -- Idempotent only for an identical, unused, unexpired approval.
    if v_approval.used_at is null
       and v_approval.expires_at > now()
       and v_approval.user_id = v_user
       and v_approval.session_id = v_session.id
       and v_approval.command_type = v_proposal.command_type
       and v_approval.approved_payload is not distinct from v_proposal.payload then
      return v_approval.expires_at;
    end if;
    -- An unused approval past its short execution window may be replaced: the
    -- human is re-approving the same still-pending proposal. A used approval
    -- (or a live one bound to other payload/session) is never overwritten.
    if v_approval.used_at is null and v_approval.expires_at <= now() then
      update public.mcp_approvals
         set session_id = v_session.id,
             approved_payload = v_proposal.payload,
             command_type = v_proposal.command_type,
             expires_at = v_expires,
             created_at = now()
       where confirmation_id = v_proposal.id;
      return v_expires;
    end if;
    raise exception 'approval_conflict';
  end if;

  return v_expires;
end;
$$;
revoke all on function public.mint_mcp_approval(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.mint_mcp_approval(uuid, jsonb) to authenticated;

-- ============================================================
-- 7. Execute: dedicated service-role executor for approved proposals
-- ============================================================
-- Executes through the routed confirmation executor as a nested SECURITY
-- DEFINER call: confirm_command for ordinary commands, or the itemized /
-- refund-delete executors where callConfirmCommand would route them (see
-- mcp_confirmation_executor). auth.uid() is null under service_role, which
-- confirm_command's existing service_role branch permits; the human identity
-- comes from the stored approval, never from the caller.
create function public.execute_mcp_approval(p_confirmation_id uuid)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_proposal public.pending_confirmations;
  v_approval public.mcp_approvals;
  v_session public.mcp_sessions;
  v_executor text;
  v_result jsonb;
begin
  if current_setting('role', true) is distinct from 'service_role' then
    raise exception 'not_authorized';
  end if;

  -- Same lock order as the transfer executor: proposal, then approval.
  select * into v_proposal
    from public.pending_confirmations
   where id = p_confirmation_id
   for update;
  if not found then raise exception 'confirmation_not_found'; end if;

  select * into v_approval
    from public.mcp_approvals
   where confirmation_id = p_confirmation_id
   for update;
  if not found then raise exception 'human_approval_required'; end if;

  if v_approval.user_id <> v_proposal.user_id then
    raise exception 'approval_mismatch';
  end if;
  if v_proposal.session_id is null
     or v_approval.session_id <> v_proposal.session_id then
    raise exception 'approval_mismatch';
  end if;
  if v_approval.command_type <> v_proposal.command_type
     or v_approval.approved_payload is distinct from v_proposal.payload then
    raise exception 'proposal_changed';
  end if;

  -- Re-check the session at execution time (same checks as the transfer
  -- executor): approval does not outlive the session it was minted under.
  select * into v_session
    from public.mcp_sessions
   where id = v_proposal.session_id
   for share;
  if not found
     or v_session.user_id <> v_proposal.user_id
     or v_session.revoked_at is not null
     or (v_session.expires_at is not null and v_session.expires_at <= now())
     or not ('write' = any (v_session.scopes)) then
    raise exception 'mcp_session_not_authorized';
  end if;

  if v_approval.used_at is not null then
    if v_proposal.status = 'confirmed' and v_approval.result is not null then
      return v_approval.result;
    end if;
    raise exception 'approval_already_used';
  end if;
  if v_approval.expires_at <= now() then raise exception 'human_approval_expired'; end if;
  if v_proposal.status <> 'pending' then raise exception 'confirmation_not_pending'; end if;
  if v_proposal.expires_at <= now() then
    update public.pending_confirmations set status = 'expired' where id = v_proposal.id;
    return jsonb_build_object('error', 'confirmation_expired');
  end if;

  v_executor := public.mcp_confirmation_executor(
    v_approval.user_id, v_approval.command_type, v_approval.approved_payload
  );
  if v_executor = 'confirm_itemized_transaction' then
    v_result := public.confirm_itemized_transaction(v_approval.user_id, p_confirmation_id, 'web');
  elsif v_executor = 'confirm_refund_transaction_delete' then
    v_result := public.confirm_refund_transaction_delete(v_approval.user_id, p_confirmation_id, 'web');
  else
    v_result := public.confirm_command(v_approval.user_id, p_confirmation_id, 'web');
  end if;
  if v_result ? 'error' then
    -- The executors only return an error object for an expired proposal;
    -- raise so the expired transition rolls back with the rest of this call.
    raise exception '%', v_result->>'error';
  end if;

  update public.mcp_approvals
     set used_at = now(), result = v_result
   where confirmation_id = p_confirmation_id;
  insert into public.audit_log (user_id, actor, action, entity_type, entity_id, after)
  values (
    v_approval.user_id, 'web', 'mcp_proposal_executed', 'pending_confirmation',
    p_confirmation_id,
    jsonb_build_object(
      'approval_id', p_confirmation_id,
      'command_type', v_approval.command_type,
      'session_id', v_approval.session_id
    )
  );
  return v_result;
end;
$$;
revoke all on function public.execute_mcp_approval(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.execute_mcp_approval(uuid) to service_role;

-- ============================================================
-- 8. Generic confirmers are no longer service-role entry points
-- ============================================================
-- Keep authenticated. The dedicated MCP executors above (approval-bound) and
-- confirm_approved_mcp_transfer (transfer-bound) are the only service-role
-- paths to confirmation.
revoke execute on function public.confirm_command(uuid, uuid, audit_actor)
  from service_role;
revoke execute on function public.confirm_itemized_transaction(uuid, uuid, audit_actor)
  from service_role;
revoke execute on function public.confirm_refund_transaction_delete(uuid, uuid, audit_actor)
  from service_role;

-- Proposals stay append-only from the client side: INSERT remains (propose is
-- a plain insert), but DELETE is removed from service_role and anon.
-- A BEFORE INSERT guard requiring session_id for source='mcp' is deliberately
-- NOT added here: the only insert path is propose (which supplies the session
-- from the server-built AuthContext), and existing Phase-18 smoke fixtures
-- insert mcp rows directly without one. mint_mcp_approval rejects a null
-- session instead, at the authorization boundary (tested).
revoke delete on public.pending_confirmations from service_role, anon;

-- ============================================================
-- 9. Legacy MCP transfer approval must be bound to the proposal's session
-- ============================================================
-- approve_mcp_transfer already receives the verified session; this trigger
-- makes the database enforce that it equals the session recorded on the
-- proposal. Legacy transfer proposals with a null session can no longer be
-- approved (fail closed) and simply expire.
create function public.guard_mcp_transfer_approval_session()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_session uuid;
begin
  select session_id into v_session
    from public.pending_confirmations
   where id = new.confirmation_id;
  if v_session is null or new.session_id is distinct from v_session then
    raise exception 'mcp_approval_session_mismatch' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger guard_mcp_transfer_approval_session
  before insert or update on public.mcp_transfer_approvals
  for each row execute function public.guard_mcp_transfer_approval_session();
revoke all on function public.guard_mcp_transfer_approval_session()
  from public, anon, authenticated, service_role;
