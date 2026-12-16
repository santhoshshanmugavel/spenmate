"use server";

import { redirect } from "next/navigation";
import {
  cancelPendingCommand,
  confirmCommand,
  executeApprovedMcpTransfer,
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

/** Maps approve_mcp_transfer RPC error text onto reasons the complete page can render safely. */
function transferApprovalReason(message: string | undefined): string {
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

/** Stable stringify so a payload round-tripped through a form binding compares exactly. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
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

  const { error } = await supabase.rpc("approve_mcp_transfer", {
    p_confirmation_id: confirmationId,
    p_session_id: sessionId,
    p_expected_payload: displayedPayload,
  });
  if (error) return redirect(errorPath(transferApprovalReason(error.message)));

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
 * Approval for every non-transfer MCP command. The action is bound to the
 * proposal id AND the payload the page displayed; it re-reads the proposal
 * and refuses unless the stored payload is exactly equal to the displayed
 * one. This is a check-then-act guard, not an atomic guarantee: it narrows,
 * but cannot fully close, the window between display and confirmation.
 * Database-level payload binding is A2b.
 */
export async function confirmMcpProposalAction(
  confirmationId: string,
  displayedPayload: Record<string, unknown>,
) {
  const { supabase, user } = await requireSignedInUser();

  const { data: proposal, error } = await supabase
    .from("pending_confirmations")
    .select("id,user_id,source,command_type,payload,status,expires_at")
    .eq("id", confirmationId)
    .eq("user_id", user.id)
    .maybeSingle();
  if (error || !proposal) return redirect(errorPath("proposal_unavailable"));
  if (proposal.source !== "mcp" || proposal.command_type === "transfer") {
    return redirect(errorPath("not_authorized"));
  }
  if (proposal.status !== "pending") return redirect(errorPath("confirmation_not_pending"));
  if (new Date(proposal.expires_at).getTime() <= Date.now()) {
    return redirect(errorPath("confirmation_expired"));
  }
  if (canonicalJson(proposal.payload) !== canonicalJson(displayedPayload)) {
    return redirect(errorPath("proposal_changed"));
  }

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("privacy_mode_enabled")
    .eq("user_id", user.id)
    .maybeSingle();
  // Fail closed: an unreadable profile is treated like an unavailable proposal.
  if (profileError || !profile) return redirect(errorPath("proposal_unavailable"));
  if (profile.privacy_mode_enabled) return redirect(errorPath("privacy_mode_enabled"));

  const ctx = userScopedContext(supabase, user.id, user.email ?? "");
  const result = await confirmCommand(ctx, confirmationId, "web");
  if (!result.ok) return redirect(errorPath(result.error.code));
  redirect(COMPLETE_PATH);
}

/** Cancels the signed-in user's own pending proposal. */
export async function cancelMcpProposalAction(confirmationId: string) {
  const { supabase, user } = await requireSignedInUser();

  const { data: proposal } = await supabase
    .from("pending_confirmations")
    .select("id,source,status")
    .eq("id", confirmationId)
    .eq("user_id", user.id)
    .maybeSingle();
  if (!proposal || proposal.source !== "mcp") return redirect(errorPath("not_authorized"));
  if (proposal.status !== "pending") {
    return redirect(errorPath("confirmation_not_pending"));
  }

  const ctx = userScopedContext(supabase, user.id, user.email ?? "");
  try {
    await cancelPendingCommand(ctx, confirmationId);
  } catch {
    return redirect(errorPath("cancel_failed"));
  }
  redirect(MCP_SETTINGS_PATH);
}
