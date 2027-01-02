import { z } from "zod";
import { proposeConfirmation, type PendingConfirmationRow } from "@spencare/domain-infra";
import { getProfile } from "../queries/getProfile.js";
import type { McpAuthContext } from "../commands/mcpSessions.js";
import type { AuthContext } from "../types.js";
import { assertOwnedReferences } from "./ownership.js";
import { McpActionError, previewHelpers, type AnyMcpAction, type McpActionPreview } from "./types.js";
import { findMcpAction } from "./registry.js";

export const MCP_ACTION_PREFIX = "mcpAction:";
const EXPIRY_MS = 10 * 60 * 1000;

export function isMcpActionCommandType(commandType: string): boolean {
  return commandType.startsWith(MCP_ACTION_PREFIX);
}

export function mcpActionForCommandType(commandType: string): AnyMcpAction | undefined {
  return isMcpActionCommandType(commandType) ? findMcpAction(commandType.slice(MCP_ACTION_PREFIX.length)) : undefined;
}

/** Fails closed: anything but an explicit `false` counts as Privacy Mode on. */
async function privacyModeOn(ctx: AuthContext): Promise<boolean> {
  try {
    const profile = await getProfile(ctx);
    return profile?.privacy_mode_enabled !== false;
  } catch {
    return true;
  }
}

function parse(action: AnyMcpAction, raw: unknown, shape: z.ZodRawShape = action.shape): Record<string, unknown> {
  const parsed = z.object(shape).strict().safeParse(raw ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new McpActionError("validation_error", issue ? `${issue.path.join(".") || "input"}: ${issue.message}` : "That input is invalid.");
  }
  const input = parsed.data as Record<string, unknown>;
  action.check?.(input as never);
  return input;
}

/** A stored payload carries the tool input plus the values pinned when it was proposed. */
const parseStored = (action: AnyMcpAction, payload: unknown) => parse(action, payload, { ...action.shape, ...action.pinned });

/** Stores a pending proposal. Nothing else is written. */
export async function proposeMcpAction(ctx: McpAuthContext, action: AnyMcpAction, raw: unknown) {
  const input = parse(action, raw);
  await assertOwnedReferences(ctx.supabase, ctx.userId, input, action.refs);
  const payload = action.pin ? { ...input, ...(await action.pin(ctx, input as never)) } : input;
  const preview = await action.preview(ctx, payload as never, previewHelpers(await privacyModeOn(ctx)));
  const row = await proposeConfirmation(ctx.supabase, ctx.userId, {
    source: "mcp",
    commandType: `${MCP_ACTION_PREFIX}${action.name}`,
    payload,
    preview: preview as unknown as Record<string, unknown>,
    expiresInMs: EXPIRY_MS,
    mcpSessionId: ctx.mcpSessionId,
  });
  return { confirmationId: row.id, summary: preview.summary, fields: preview.fields, expiresAt: row.expires_at };
}

/**
 * Rebuilds the preview from the stored payload, for the approval page. The user
 * approves what will actually run, with current names and unmasked amounts.
 */
export async function renderMcpActionPreview(ctx: AuthContext, commandType: string, payload: unknown): Promise<McpActionPreview> {
  const action = mcpActionForCommandType(commandType);
  if (!action) throw new McpActionError("unsupported_command_type", "That command type isn't supported.");
  const input = parseStored(action, payload);
  await assertOwnedReferences(ctx.supabase, ctx.userId, input, action.refs);
  return action.preview(ctx, input as never, previewHelpers(false));
}

/**
 * Executes one approved proposal with the signed-in user's own session.
 *
 * The claim is a single conditional update, so concurrent or replayed calls
 * can run the action at most once. A crash after the claim leaves it consumed
 * and unexecuted, never executed twice.
 */
export async function executeMcpAction(ctx: AuthContext, pending: PendingConfirmationRow): Promise<Record<string, unknown>> {
  const action = mcpActionForCommandType(pending.command_type);
  if (!action || pending.source !== "mcp" || pending.user_id !== ctx.userId) {
    throw new McpActionError("unsupported_command_type", "That command type isn't supported.");
  }
  const input = parseStored(action, pending.payload);
  await assertOwnedReferences(ctx.supabase, ctx.userId, input, action.refs);

  const now = new Date().toISOString();
  const { data: claimed, error: claimError } = await ctx.supabase
    .from("pending_confirmations")
    .update({ status: "confirmed", confirmed_at: now })
    .eq("id", pending.id)
    .eq("user_id", ctx.userId)
    .eq("status", "pending")
    .gt("expires_at", now)
    .select("id");
  if (claimError) throw claimError;
  if (!claimed?.length) throw new McpActionError("confirmation_not_pending", "That proposal was already confirmed, cancelled, or has expired.");

  let result: Record<string, unknown>;
  try {
    const value = await action.execute(ctx, input as never);
    result = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : { done: true, value: value ?? null };
  } catch (err) {
    const safe = err instanceof McpActionError ? err : new McpActionError("execution_failed", "That action couldn't be completed.");
    await recordOutcome(ctx, pending.id, { status: "cancelled", cancelled_at: new Date().toISOString(), execution_result: { ok: false, code: safe.code, message: safe.message } });
    throw safe;
  }

  await recordOutcome(ctx, pending.id, { execution_result: { ok: true } });
  // audit_log accepts only service-role inserts; the entry records who approved what.
  await ctx.serviceRoleSupabase.from("audit_log").insert({
    user_id: ctx.userId,
    actor: "mcp",
    action: "command_confirmed",
    entity_type: pending.command_type,
    entity_id: pending.id,
    before: null,
    after: { approvedIn: "mcp" },
  });
  return result;
}

/** Best effort: the action already ran (or failed), so a failed note must not change its outcome. */
async function recordOutcome(ctx: AuthContext, confirmationId: string, patch: Record<string, unknown>): Promise<void> {
  await ctx.supabase
    .from("pending_confirmations")
    .update(patch as never)
    .eq("id", confirmationId)
    .eq("user_id", ctx.userId);
}
