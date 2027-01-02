"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import type { Database } from "@spencare/domain-infra";
import { callConfirmApprovedMcpTransfer } from "@spencare/domain-infra";
import { confirmCommand } from "@spencare/ai";
import type { AuthContext } from "@spencare/domain-application";
import { cancelMcpPendingCommand } from "@spencare/domain-application";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";

type Payload = Database["public"]["Functions"]["approve_mcp_transfer"]["Args"]["p_expected_payload"];

/**
 * The signed-in user approves the exact proposal displayed by the page.
 *
 * MCP clients can no longer confirm financial proposals, so this
 * authenticated approval IS the confirmation: after the approval row is
 * written, the exact approved transfer is recorded server-side. The
 * confirm_approved_mcp_transfer RPC re-verifies the session, the stored
 * payload and the human approval inside the payment transaction.
 */
export async function approveMcpTransferAction(
  confirmationId: string,
  sessionId: string,
  displayedPayload: Payload,
) {
  const supabase = await createServerSupabaseClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated.");

  const { error } = await supabase.rpc("approve_mcp_transfer", {
    p_confirmation_id: confirmationId,
    p_session_id: sessionId,
    p_expected_payload: displayedPayload,
  });
  if (error) throw new Error("The transfer could not be approved. Reload and review it again.");

  try {
    await callConfirmApprovedMcpTransfer(
      createServiceRoleSupabaseClient(),
      confirmationId,
      sessionId,
    );
  } catch {
    throw new Error(
      "The transfer was approved but could not be recorded. Open MCP settings and review it again.",
    );
  }

  redirect("/settings/mcp/approve/complete");
}

/** Resolves AuthContext from the verified web session -- never a client-supplied user id. */
async function requireAuthContext(): Promise<AuthContext> {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated.");
  return {
    userId: user.id,
    email: user.email ?? "",
    supabase,
    serviceRoleSupabase: createServiceRoleSupabaseClient(),
  };
}

/**
 * The generic MCP-proposal confirm path (non-transfer). Routes through the
 * canonical `confirmCommand(ctx, id, "spensa")` cascade -- the exact path the
 * Spensa web chat uses -- so every existing single-use, expiry, ownership and
 * source-gate guarantee applies unchanged. MCP-sourced transfers keep their
 * dedicated flow (`approveMcpTransferAction`), and MCP-sourced
 * privacy/profile proposals are rejected by `confirmCommand` itself (the page
 * surfaces those states rather than bypassing them). Success only returns once
 * the confirm RPC has persisted the mutation; failures come back as a
 * structured `{ok:false,error}` for the card to render.
 */
export async function confirmMcpProposalAction(confirmationId: string) {
  const ctx = await requireAuthContext();
  const result = await confirmCommand(ctx, confirmationId, "spensa");
  if (result.ok) {
    revalidatePath("/cash-flow");
    revalidatePath("/goals");
    revalidatePath("/home");
    revalidatePath("/plans");
    revalidatePath("/settings/mcp");
    // Registry actions reach further (vehicles, EPFO, preferences, Smart Save).
    revalidatePath("/", "layout");
    redirect("/settings/mcp/approve/complete");
  }
  return result;
}

/** Cancels a pending MCP proposal from the signed-in user's own page. */
export async function cancelMcpProposalAction(confirmationId: string) {
  const ctx = await requireAuthContext();
  await cancelMcpPendingCommand(ctx, confirmationId);
  revalidatePath("/settings/mcp");
  return { ok: true as const };
}
