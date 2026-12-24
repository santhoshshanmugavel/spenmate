"use server";

import { redirect } from "next/navigation";
import type { Database } from "@spencare/domain-infra";
import { callConfirmApprovedMcpTransfer } from "@spencare/domain-infra";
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
