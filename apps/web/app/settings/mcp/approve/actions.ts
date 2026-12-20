"use server";

import { redirect } from "next/navigation";
import {
  cancelMcpProposal,
  executeApprovedMcpTransfer,
  executeMcpApproval,
  mintMcpApproval,
  type AuthContext,
} from "@spencare/domain-application";
import type { Database } from "@spencare/domain-infra";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";

type Payload = Database["public"]["Functions"]["approve_mcp_transfer"]["Args"]["p_expected_payload"];

const COMPLETE_PATH = "/settings/mcp/approve/complete";
const MCP_SETTINGS_PATH = "/settings/mcp";

/** Only these reason codes may ever appear in the URL; anything else is collapsed. */
const SAFE_REASONS = new Set([
  "approval_failed",
  "transfer_failed",
  "cancel_failed",
  "proposal_changed",
  "proposal_unavailable",
  "confirmation_expired",
  "confirmation_not_pending",
  "not_authorized",
  "privacy_mode_enabled",
  "unknown",
]);

function errorPath(reason: string): string {
  const safe = SAFE_REASONS.has(reason) ? reason : "unknown";
  return `${COMPLETE_PATH}?status=error&reason=${encodeURIComponent(safe)}`;
}

/** Maps approval/execution RPC error text onto reasons the complete page can render safely. */
function approvalReason(message: string | undefined): string {
  const mappings: [needle: string, reason: string][] = [
    ["proposal_changed", "proposal_changed"],
    ["confirmation_expired", "confirmation_expired"],
    ["confirmation_not_pending", "confirmation_not_pending"],
    ["confirmation_not_found", "proposal_unavailable"],
    ["privacy_mode_enabled", "privacy_mode_enabled"],
    ["mcp_session_not_authorized", "not_authorized"],
    ["not_authorized", "not_authorized"],
  ];
  return mappings.find(([needle]) => message?.includes(needle))?.[1] ?? "approval_failed";
}

function errorMessage(err: unknown): string | undefined {
  if (err instanceof Error) return err.message;
  return typeof err === "string" ? err : undefined;
}

async function requireSignedInUser() {
  const supabase = await createServerSupabaseClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated.");
  return { supabase, user };
}

function authContext(
  supabase: AuthContext["supabase"],
  userId: string,
  email: string,
  serviceRoleSupabase: AuthContext["serviceRoleSupabase"],
): AuthContext {
  return { userId, email, supabase, serviceRoleSupabase };
}

/**
 * `confirmCommand`/`cancelPendingCommand` only read `ctx.supabase`. The
 * user-scoped client fills both slots so these paths never create -- and
 * cannot accidentally use -- a service-role client.
 */
function userScopedContext(
  supabase: AuthContext["supabase"],
  userId: string,
  email: string,
): AuthContext {
  return { userId, email, supabase, serviceRoleSupabase: supabase };
}

/**
 * Privacy gate shared by both approval paths. Fails closed: an unreadable
 * profile is treated like an unavailable proposal, and Privacy Mode blocks
 * approval outright. One implementation so the transfer and generic paths
 * cannot drift apart.
 */
async function privacyApprovalError(
  supabase: AuthContext["supabase"],
  userId: string,
): Promise<"proposal_unavailable" | "privacy_mode_enabled" | null> {
  const { data: profile, error } = await supabase
    .from("profiles")
    .select("privacy_mode_enabled")
    .eq("user_id", userId)
    .maybeSingle();
  if (error || !profile) return "proposal_unavailable";
  // Fail closed on anything but an explicit false, matching the P7 contract.
  if (profile.privacy_mode_enabled !== false) return "privacy_mode_enabled";
  return null;
}

/**
 * Transfer approval keeps the existing two-step design: the signed-in user
 * approves the exact stored payload through `approve_mcp_transfer` (which
 * writes a single-use, five-minute `mcp_transfer_approvals` row), then the
 * approved transfer is executed server-side through the service-role-only
 * `confirm_approved_mcp_transfer` RPC. The service-role key never leaves
 * this server action.
 */
export async function approveMcpTransferAction(
  confirmationId: string,
  sessionId: string,
  displayedPayload: Payload,
) {
  const { supabase, user } = await requireSignedInUser();

  const privacyError = await privacyApprovalError(supabase, user.id);
  if (privacyError) return redirect(errorPath(privacyError));

  const { error } = await supabase.rpc("approve_mcp_transfer", {
    p_confirmation_id: confirmationId,
    p_session_id: sessionId,
    p_expected_payload: displayedPayload,
  });
  if (error) return redirect(errorPath(approvalReason(error.message)));

  const serviceRoleSupabase = createServiceRoleSupabaseClient();
  const ctx = authContext(serviceRoleSupabase, user.id, user.email ?? "", serviceRoleSupabase);
  try {
    await executeApprovedMcpTransfer(ctx, confirmationId, sessionId);
  } catch {
    return redirect(errorPath("transfer_failed"));
  }
  redirect(COMPLETE_PATH);
}

/**
 * Approval for every non-transfer MCP command. The signed-in user mints a
 * single-use approval bound to the exact payload the page displayed
 * (`mint_mcp_approval`, authenticated client, re-checked against the stored
 * proposal by the database), then the approved proposal is executed
 * server-side through the service-role-only `execute_mcp_approval`. The
 * service-role key never leaves this server action, and no identity is
 * accepted from the client -- both RPCs resolve it from the session.
 */
export async function confirmMcpProposalAction(
  confirmationId: string,
  displayedPayload: Record<string, unknown>,
) {
  const { supabase, user } = await requireSignedInUser();

  const privacyError = await privacyApprovalError(supabase, user.id);
  if (privacyError) return redirect(errorPath(privacyError));

  const userCtx = userScopedContext(supabase, user.id, user.email ?? "");
  try {
    await mintMcpApproval(userCtx, confirmationId, displayedPayload);
  } catch (err) {
    return redirect(errorPath(approvalReason(errorMessage(err))));
  }

  const serviceRoleSupabase = createServiceRoleSupabaseClient();
  const serviceCtx = authContext(serviceRoleSupabase, user.id, user.email ?? "", serviceRoleSupabase);
  try {
    await executeMcpApproval(serviceCtx, confirmationId);
  } catch (err) {
    return redirect(errorPath(approvalReason(errorMessage(err))));
  }
  redirect(COMPLETE_PATH);
}

/** Cancels the signed-in user's own pending MCP proposal; the RPC enforces ownership and source. */
export async function cancelMcpProposalAction(confirmationId: string) {
  const { supabase, user } = await requireSignedInUser();
  const ctx = userScopedContext(supabase, user.id, user.email ?? "");
  try {
    await cancelMcpProposal(ctx, confirmationId);
  } catch {
    return redirect(errorPath("cancel_failed"));
  }
  redirect(MCP_SETTINGS_PATH);
}
