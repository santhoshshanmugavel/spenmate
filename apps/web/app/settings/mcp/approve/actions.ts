"use server";

import { redirect } from "next/navigation";
import type { Database } from "@spencare/domain-infra";
import { createServerSupabaseClient } from "@/lib/supabase/server";

type Payload = Database["public"]["Functions"]["approve_mcp_transfer"]["Args"]["p_expected_payload"];

/** The signed-in user approves the exact proposal displayed by the page. */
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
  redirect("/settings/mcp/approve/complete");
}
