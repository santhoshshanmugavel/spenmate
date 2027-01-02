import {
  callConfirmCommand,
  callConfirmMcpCommand,
  cancelConfirmation,
  cancelMcpConfirmation,
  getPendingConfirmation,
  proposeConfirmation,
  getPlannedCommitment,
  getMerchant,
  type ConfirmationSource,
} from "@spencare/domain-infra";
import type { ConfirmationCommandType } from "@spencare/validation";
import { proposeRecommendedBudgetSchema } from "@spencare/validation";
import { describeAmountForProvider } from "@spencare/domain-core";
import type { BudgetRecommendation } from "../queries/budgetRecommendations.js";
import { currentBudgetPeriodStart, getBudgetRecommendations } from "../queries/budgetRecommendations.js";
import { listBudgets } from "../queries/budgets.js";
import type { AuthContext } from "../types.js";
import type { McpAuthContext } from "./mcpSessions.js";
import { resolveCommitmentMerchant } from "../queries/commitmentMerchant.js";
import { assertOwnedReferences } from "../mcpActions/ownership.js";
import { executeMcpAction, isMcpActionCommandType } from "../mcpActions/lifecycle.js";
import { McpActionError } from "../mcpActions/types.js";

/**
 * The canonical propose/confirm confirmation cascade (api-architecture.md
 * §2-3; ADR-0007). MOVED HERE from `packages/ai` during Phase 18 (MCP
 * Integration), locked decision #2: `apps/mcp-server` may depend on
 * `packages/domain/application` and nothing above it (mcp-architecture.md
 * §1's own layering diagram excludes `packages/ai` entirely), so the one
 * generic confirmation mechanism both Spensa and MCP must share can only
 * live here, not in `packages/ai` where Phase 16 originally placed it.
 *
 * `packages/ai/src/confirmation.ts` is now a thin re-export of this module
 * -- there is exactly ONE implementation, never two. Nothing about the
 * mechanism itself changed: still a plain authenticated insert for
 * propose (the table's own RLS already scopes it), still the atomic
 * `confirm_command` SECURITY DEFINER RPC for confirm, still single-use,
 * expiring, ownership-scoped, and stale-state-aware exactly as Phase 16
 * built and `security_smoke.sh` already proves (130+ passing checks,
 * unaffected by this relocation since the underlying RPC/table/RLS never
 * changed).
 */

const CONFIRMATION_EXPIRY_MS = 10 * 60 * 1000;

export interface ProposalPreviewField {
  label: string;
  value: string;
}

export interface ProposalResult {
  confirmationId: string;
  summary: string;
  fields: ProposalPreviewField[];
  expiresAt: string;
}

/**
 * `proposeCommand`. `source` is REQUIRED, never defaulted -- Phase 18's
 * locked rule is that the confirmation source/audit actor must always be
 * the caller's own real identity ("mcp" for MCP, "spensa" for Spensa),
 * never silently inherited from a repo-layer default a caller forgot to
 * override. `privacyModeEnabled` governs whether the preview's own amount
 * text is redacted (the same narrow mitigation applied to AiContext in
 * Phase 16) -- a proposal's summary could otherwise be the one place a
 * real figure leaks into a provider-bound message, and now, since MCP is
 * also an external boundary, the one place it leaks to an external MCP
 * client too.
 */
export async function proposeCommand(
  ctx: AuthContext,
  source: ConfirmationSource,
  commandType: ConfirmationCommandType,
  payload: Record<string, unknown>,
  preview: { summary: string; fields: ProposalPreviewField[] },
): Promise<ProposalResult> {
  if (commandType === "createBudget") {
    throw new Error(
      "Budget proposals must use proposeRecommendedBudgetCommand. Manual budget creation uses the authenticated Budgets form.",
    );
  }
  if (commandType === "updateBudget" || commandType === "deleteBudget" || commandType === "deleteBudgetAndUpcoming") {
    throw new Error(
      "Budget edits and deletions cannot be proposed through this generic path. Use the authenticated Budgets interface.",
    );
  }
  if (commandType === "createCommitment" || commandType === "updateCommitment") {
    let current: Awaited<ReturnType<typeof getPlannedCommitment>> = null;
    if (commandType === "updateCommitment") {
      current = await getPlannedCommitment(ctx.supabase, ctx.userId, String(payload.commitmentId));
      if (!current) throw new Error("Commitment not found.");
    }
    const supplied = payload.merchantIdentityId !== undefined;
    const merchantId = !supplied && current?.merchant_identity_id
      ? current.merchant_identity_id
      : await resolveCommitmentMerchant(ctx, String(payload.name ?? current?.name ?? ""),
        supplied ? payload.merchantIdentityId as string | null : undefined);
    // An omitted merchant field on a linked update stays omitted (PATCH semantics).
    const resolvedPayload = supplied || (merchantId !== null && !current?.merchant_identity_id)
      ? { ...payload, merchantIdentityId: merchantId }
      : payload;
    const merchant = merchantId ? await getMerchant(ctx.supabase, ctx.userId, merchantId) : null;
    const fields = merchant
      ? [...preview.fields, { label: "Merchant", value: merchant.canonical_name }]
      : preview.fields;
    return persistProposal(ctx, source, commandType, resolvedPayload, { ...preview, fields });
  }
  return persistProposal(ctx, source, commandType, payload, preview);
}

export type BudgetRecommendationProposalSource = Extract<ConfirmationSource, "spensa">;

/**
 * The only provider-facing path that may create a pending budget proposal.
 * It accepts no amount: the authoritative recommendation is recalculated
 * here, then persisted with its source marker and evidence preview.
 */
export async function proposeRecommendedBudgetCommand(
  ctx: AuthContext,
  source: BudgetRecommendationProposalSource,
  rawInput: unknown,
  privacyModeEnabled: boolean,
): Promise<ProposalResult> {
  if (source !== "spensa") {
    throw new Error("Unsupported source for a history-based budget proposal.");
  }
  const parsed = proposeRecommendedBudgetSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? "Invalid budget recommendation request.");
  }

  const periodStart = parsed.data.periodStart ?? currentBudgetPeriodStart();
  const [recommendations, existingBudgets] = await Promise.all([
    getBudgetRecommendations(ctx, periodStart, { categoryId: parsed.data.categoryId }),
    listBudgets(ctx, { periodStart }),
  ]);
  const recommendation = recommendations[0];
  if (!recommendation) throw new Error("That category isn't available for budgeting.");
  if (existingBudgets.some((budget) => budget.category_id === parsed.data.categoryId)) {
    throw new Error("A budget already exists for that category and month. Edit it or choose another month.");
  }
  if (!recommendation.eligible) {
    throw new Error(
      recommendation.reason === "insufficient_history"
        ? `I can't recommend a limit yet: recorded category activity is available in ${recommendation.observedMonths} of the 3 completed months. You can still create a manual budget.`
        : "The recorded spending is outside the supported budget range. You can still create a manual budget.",
    );
  }

  const amountText = describeAmountForProvider(
    recommendation.suggestedLimitMinor,
    "INR",
    privacyModeEnabled,
  );
  const fields: ProposalPreviewField[] = [
    { label: "Category", value: recommendation.categoryName },
    { label: "Target month", value: periodStart },
    { label: "Suggested monthly limit", value: amountText },
    {
      label: "Method",
      value:
        "For each of the 3 completed months, net category spend is expenses minus linked refunds, floored at zero. The limit is the average of those three monthly values, rounded up to the next minor unit; transfers and ordinary income are excluded; no buffer is added.",
    },
    ...recommendation.months.map((month) => ({
      label: `${month.periodStart.slice(0, 7)} net recorded spend`,
      value: describeAmountForProvider(Number(month.spendMinor), "INR", privacyModeEnabled),
    })),
  ];

  return persistProposal(
    ctx,
    source,
    "createBudget",
    {
      categoryId: recommendation.categoryId,
      amountMinor: recommendation.suggestedLimitMinor,
      periodStart,
      budgetProposalKind: "history_recommendation",
    },
    {
      summary: `Propose a ${amountText} monthly budget for ${recommendation.categoryName}, based on the prior 3 completed months.`,
      fields,
    },
  );
}

/** Payload ids whose table differs from the usual meaning of the field name. */
function referenceTables(commandType: string): Record<string, string> {
  return commandType.endsWith("GoalContributionPlan") ? { planId: "goal_contribution_plans" } : {};
}

async function persistProposal(
  ctx: AuthContext,
  source: ConfirmationSource,
  commandType: ConfirmationCommandType,
  payload: Record<string, unknown>,
  preview: { summary: string; fields: ProposalPreviewField[] },
): Promise<ProposalResult> {
  // MCP proposals are bound to the proposing session, and may only reference
  // records the authenticated user owns (the MCP client bypasses RLS).
  const mcpSessionId = source === "mcp" ? (ctx as McpAuthContext).mcpSessionId : undefined;
  if (source === "mcp") await assertOwnedReferences(ctx.supabase, ctx.userId, payload, referenceTables(commandType));
  const row = await proposeConfirmation(ctx.supabase, ctx.userId, {
    ...(mcpSessionId ? { mcpSessionId } : {}),
    source,
    commandType,
    payload,
    preview: preview as unknown as Record<string, unknown>,
    expiresInMs: CONFIRMATION_EXPIRY_MS,
  });
  return {
    confirmationId: row.id,
    summary: preview.summary,
    fields: preview.fields,
    expiresAt: row.expires_at,
  };
}

export interface ConfirmResult {
  ok: true;
  result: Record<string, unknown>;
}
export interface ConfirmError {
  ok: false;
  error: { code: string; message: string };
}

const CONFIRM_ERROR_MESSAGES: Record<string, string> = {
  // confirmation lifecycle
  confirmation_not_found: "That proposal wasn't found, or belongs to someone else.",
  confirmation_not_pending: "That proposal was already confirmed, cancelled, or has expired.",
  confirmation_expired: "That proposal has expired. Ask again to propose a new one.",
  not_authorized: "You're not authorized to confirm that proposal.",
  human_approval_required: "Review and approve this transfer in the authenticated Spenmate MCP settings before confirming it.",
  human_approval_expired: "The transfer approval expired. Review it again in Spenmate.",
  proposal_changed: "The proposed transfer changed after approval. Review it again in Spenmate.",
  mcp_session_not_authorized: "The connection that proposed this is no longer authorized. Reconnect your assistant and ask again.",
  // MCP-sourced proposals confirmed via the generic path (keyed off the proposal's
  // own stored `source`, never the caller-supplied `actor` -- see confirmCommand).
  // Proposed names pending reconciliation with the SQL-layer exception codes
  // Database/Security add in the parallel confirm_command_pre_refund migration.
  mcp_confirmation_not_allowed: "This proposal was created by an MCP client and can't be confirmed this way. Privacy Mode and profile privacy settings can only be changed directly in the authenticated Spenmate settings.",
  mcp_confirmation_requires_dedicated_approval: "This transfer was created by an MCP client and can only be approved on the dedicated MCP transfer approval page (Settings → MCP), not confirmed here.",
  // create_transaction / mark_bill_paid / transfer
  account_not_eligible: "That account can't be used for this transaction — it may be archived or the wrong type.",
  category_not_found: "That category wasn't found.",
  category_required: "A category is required.",
  account_linked_to_goals: "This account funds an active goal. Change the goal's funding account before archiving it.",
  goal_not_eligible: "Contribution plans can only be added to an active goal.",
  invalid_account_identity: "Enter the institution name and its 4-digit number ending.",
  // create_bill / bill_definitions ownership trigger
  merchant_identity_not_found: "That merchant wasn't found.",
  unsupported_transaction_type: "That transaction type isn't supported.",
  invalid_amount: "The amount must be greater than zero.",
  // generic record mutations
  record_not_found: "That record wasn't found, or belongs to someone else.",
  unsupported_command_type: "That command type isn't supported.",
  already_actioned: "That item was already accepted or rejected.",
  // plan operations
  plan_not_found: "That plan wasn't found.",
  plan_not_empty: "The plan can't be deleted because it still has items.",
  plan_item_not_found: "That plan item wasn't found.",
  invalid_transition: "That status change isn't allowed.",
  // association failures
  goal_association_failed: "Couldn't link that goal — it may not exist.",
  commitment_association_failed: "Couldn't link that commitment — it may not exist.",
  account_association_failed: "Couldn't link that account — it may not exist.",
  transaction_association_failed: "Couldn't link that transaction — it may not exist.",
  validation_error: "One or more fields failed validation.",
};

/**
 * `confirmCommand`. `actor` is REQUIRED, matching `proposeCommand`'s
 * `source`, but it now plays a narrower role: it is an audit-trail label
 * for which surface made *this* confirm call (passed through to
 * `callConfirmCommand`'s `p_actor` for RPC attribution) and it still gates
 * the budget-family block below, unchanged from before. It is NOT used to
 * decide any other MCP-specific restriction, because `actor` is caller
 * supplied and the one production caller of this generic path
 * (`confirmCommandAction`) always passes `actor: "spensa"`, even when
 * confirming an MCP-originated proposal via the ordinary web Confirm
 * button -- gating on `actor` for those restrictions would let such a
 * proposal through with none of them applied. Instead, every other
 * restriction keys off the pending confirmation's own stored `source`
 * column, fetched once up front and set immutably at propose time, which
 * the caller of this function cannot influence.
 */
export async function confirmCommand(ctx: AuthContext, confirmationId: string, actor: ConfirmationSource): Promise<ConfirmResult | ConfirmError> {
  try {
    const pending = await getPendingConfirmation(ctx.supabase, ctx.userId, confirmationId);
    if (pending && pending.user_id !== ctx.userId) {
      return {
        ok: false,
        error: { code: "confirmation_not_found", message: CONFIRM_ERROR_MESSAGES.confirmation_not_found! },
      };
    }
    // Revocation applies at execution time: a proposal from a session that has
    // since been revoked, expired or lost write access can't be approved.
    if (pending?.source === "mcp" && pending.mcp_session_id && !(await mcpSessionCanWrite(ctx, pending.mcp_session_id))) {
      return { ok: false, error: { code: "mcp_session_not_authorized", message: CONFIRM_ERROR_MESSAGES.mcp_session_not_authorized! } };
    }
    if (pending && isMcpActionCommandType(pending.command_type)) {
      // In this web/Spensa confirm path, registry actions must only execute
      // under the user's own authenticated session. The MCP direct-action path
      // uses confirmMcpPendingCommand → executeMcpAction instead.
      if (actor === "mcp" || "mcpSessionId" in ctx) {
        return { ok: false, error: { code: "mcp_confirmation_not_allowed", message: CONFIRM_ERROR_MESSAGES.mcp_confirmation_not_allowed! } };
      }
      if (pending.status !== "pending") {
        return { ok: false, error: { code: "confirmation_not_pending", message: CONFIRM_ERROR_MESSAGES.confirmation_not_pending! } };
      }
      return { ok: true, result: await executeMcpAction(ctx, pending) };
    }
    if (actor === "mcp") {
      // MCP sessions do not carry a server-verifiable human-approval signal.
      // Inspect the user-scoped stored command, not model-supplied source or
      // payload metadata, and fail closed for every budget mutation.
      if (
        pending &&
        (pending.command_type === "createBudget" ||
          pending.command_type === "updateBudget" ||
          pending.command_type === "deleteBudget" ||
          pending.command_type === "deleteBudgetAndUpcoming")
      ) {
        const message =
          pending.command_type === "createBudget"
            ? "MCP cannot confirm budget proposals. Open the authenticated Spenmate web Spensa conversation containing this proposal and confirm it there."
            : "MCP cannot confirm budget edits or deletions. Review or make those changes in the authenticated Spenmate Budgets interface.";
        return {
          ok: false,
          error: {
            code: "mcp_budget_confirmation_disabled",
            message,
          },
        };
      }
    }
    if (pending?.source === "mcp" && (pending.command_type === "updatePrivacyMode" || pending.command_type === "updateProfile")) {
      // Privacy Mode (and profile privacy fields) are user-controlled only.
      // An MCP-originated proposal must never change them, no matter which
      // surface (actor) is used to confirm it.
      return {
        ok: false,
        error: {
          code: "mcp_confirmation_not_allowed",
          message: CONFIRM_ERROR_MESSAGES.mcp_confirmation_not_allowed!,
        },
      };
    }
    if (pending?.source === "mcp" && pending.command_type === "transfer") {
      // MCP-originated transfers have their own authenticated human-approval
      // lifecycle (apps/web/app/settings/mcp/approve, `approve_mcp_transfer`
      // + `callConfirmApprovedMcpTransfer`) that never goes through this
      // generic path. Reject here regardless of `actor` and point the user
      // at that dedicated flow.
      return {
        ok: false,
        error: {
          code: "mcp_confirmation_requires_dedicated_approval",
          message: CONFIRM_ERROR_MESSAGES.mcp_confirmation_requires_dedicated_approval!,
        },
      };
    }
    const result = await callConfirmCommand(ctx.supabase, ctx.userId, confirmationId, actor);
    return { ok: true, result };
  } catch (err) {
    if (err instanceof McpActionError) return { ok: false, error: { code: err.code, message: err.message } };
    const code = extractErrorCode(err);
    const message = CONFIRM_ERROR_MESSAGES[code]
      ?? (actor === "mcp" ? "Could not confirm that action." : rawErrorMessage(err) ?? "Could not confirm that action.");
    return { ok: false, error: { code, message } };
  }
}

export async function cancelPendingCommand(ctx: AuthContext, confirmationId: string): Promise<void> {
  await cancelConfirmation(ctx.supabase, ctx.userId, confirmationId);
}

/** MCP cancellation is limited to MCP-created proposals; returns whether one changed. */
export async function cancelMcpPendingCommand(ctx: AuthContext, confirmationId: string): Promise<boolean> {
  const sessionId = (ctx as Partial<McpAuthContext>).mcpSessionId;
  return sessionId
    ? cancelMcpConfirmation(ctx.supabase, ctx.userId, confirmationId, sessionId)
    : cancelMcpConfirmation(ctx.supabase, ctx.userId, confirmationId);
}

export async function getProposal(ctx: AuthContext, confirmationId: string) {
  return getPendingConfirmation(ctx.supabase, ctx.userId, confirmationId);
}

/** Supabase/PostgREST RPC errors are plain {code, details, hint, message} objects, never real Error instances -- same shape-safe extraction established since Phase 11. */
function extractErrorCode(err: unknown): string {
  if (err && typeof err === "object") {
    // Check all string fields that PostgREST populates for raise exception codes.
    const candidates = ["message", "details", "hint"].map((k) =>
      k in err ? String((err as Record<string, unknown>)[k]) : ""
    );
    for (const code of Object.keys(CONFIRM_ERROR_MESSAGES)) {
      if (candidates.some((c) => c.includes(code))) return code;
    }
  }
  return "unknown_error";
}

/** Returns the raw error message from a Supabase/PostgREST error for diagnostic fallback. */
function rawErrorMessage(err: unknown): string | undefined {
  if (err && typeof err === "object" && "message" in err) {
    const msg = String((err as { message: unknown }).message);
    return msg || undefined;
  }
  if (err instanceof Error) return err.message || undefined;
  return undefined;
}

/** Live, unexpired and write-scoped. Any lookup problem counts as no. */
async function mcpSessionCanWrite(ctx: AuthContext, sessionId: string): Promise<boolean> {
  const { data, error } = await ctx.supabase
    .from("mcp_sessions")
    .select("revoked_at, expires_at, scopes")
    .eq("id", sessionId)
    .eq("user_id", ctx.userId)
    .maybeSingle();
  if (error || !data || data.revoked_at) return false;
  if (data.expires_at && new Date(data.expires_at).getTime() <= Date.now()) return false;
  return Array.isArray(data.scopes) && (data.scopes as string[]).includes("write");
}

/**
 * Executes a stored MCP proposal. The write-scoped session the user created in
 * Spenmate Settings → MCP is the authorization. Only the proposing session can
 * execute its own proposals. Transfer, refund-reversal and profile types are
 * web-only and refused here. Registry and budget types run through TypeScript;
 * standard types use confirm_mcp_command_service.
 */
export async function confirmMcpPendingCommand(
  ctx: McpAuthContext,
  confirmationId: string,
): Promise<ConfirmResult | ConfirmError> {
  try {
    const pending = await getPendingConfirmation(ctx.supabase, ctx.userId, confirmationId);
    if (!pending || pending.user_id !== ctx.userId) {
      return {
        ok: false,
        error: { code: "confirmation_not_found", message: CONFIRM_ERROR_MESSAGES.confirmation_not_found! },
      };
    }
    if (pending.source !== "mcp") {
      return {
        ok: false,
        error: { code: "mcp_confirmation_not_allowed", message: CONFIRM_ERROR_MESSAGES.mcp_confirmation_not_allowed! },
      };
    }
    if (pending.mcp_session_id !== ctx.mcpSessionId) {
      return { ok: false, error: { code: "confirmation_not_found", message: CONFIRM_ERROR_MESSAGES.confirmation_not_found! } };
    }
    // Check session liveness at execution time so revocation is immediately
    // effective even for TypeScript-executed paths (registry actions, budgets)
    // that don't go through confirm_mcp_command_service's SQL revocation guard.
    if (!(await mcpSessionCanWrite(ctx, ctx.mcpSessionId))) {
      return { ok: false, error: { code: "mcp_session_not_authorized", message: CONFIRM_ERROR_MESSAGES.mcp_session_not_authorized! } };
    }
    await assertOwnedReferences(ctx.supabase, ctx.userId, pending.payload, referenceTables(pending.command_type));

    // Registry actions (vehicles, EPFO, plans, smart-save etc.) execute through
    // TypeScript with explicit per-row userId ownership checks. Every infra
    // function explicitly passes userId to every query, so service-role bypass
    // is safe here.
    if (isMcpActionCommandType(pending.command_type)) {
      const result = await executeMcpAction(ctx, pending);
      return { ok: true, result };
    }

    // Budget registry actions (proposeRecommendedBudget, proposeUpdateBudget,
    // proposeDeleteBudget) use the mcpAction:* prefix and are handled by the
    // executeMcpAction branch above. The non-prefixed budget types below
    // (createBudget etc.) are created only by proposeRecommendedBudgetCommand
    // which enforces source:"spensa" — so this branch is currently unreachable
    // for MCP sessions. Kept as defense-in-depth: if a future path creates a
    // non-prefixed budget proposal with source:"mcp", it routes through
    // callConfirmCommand rather than failing silently.
    if (
      pending.command_type === "createBudget" ||
      pending.command_type === "updateBudget" ||
      pending.command_type === "deleteBudget" ||
      pending.command_type === "deleteBudgetAndUpcoming"
    ) {
      const result = await callConfirmCommand(ctx.supabase, ctx.userId, confirmationId, "mcp");
      return { ok: true, result };
    }

    // proposeDeleteTransaction stores bare "reverseRefund" when the deleted
    // transaction is linked to a refund event. The registry action
    // proposeReverseRefund handles the same operation; route through
    // executeMcpAction so both paths share identical authorization.
    if (pending.command_type === "reverseRefund") {
      const result = await executeMcpAction(ctx, { ...pending, command_type: "mcpAction:proposeReverseRefund" });
      return { ok: true, result };
    }

    // Standard SQL-routed types: confirm_mcp_command_service validates the live
    // session again inside the database transaction.
    const result = await callConfirmMcpCommand(ctx.supabase, ctx.userId, ctx.mcpSessionId, confirmationId, "mcp");
    return { ok: true, result };
  } catch (err) {
    const code = extractErrorCode(err);
    const message = CONFIRM_ERROR_MESSAGES[code] ?? "Could not confirm that action.";
    return { ok: false, error: { code, message } };
  }
}

export { describeAmountForProvider };
