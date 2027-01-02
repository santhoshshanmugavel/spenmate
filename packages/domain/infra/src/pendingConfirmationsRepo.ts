import type { TypedSupabaseClient } from "./supabaseClients.js";
import type { Json } from "./generated/database.types.js";

/**
 * `pending_confirmations` (api-architecture.md §2-3, Phase 16). `propose`
 * is a plain authenticated insert -- the table already has full "own row"
 * RLS (Foundation), so no SECURITY DEFINER RPC is needed for it; only
 * `confirm` needs one, since it must execute a privileged financial
 * mutation (see the `confirm_command` migration).
 */

export type ConfirmationSource = "web" | "spensa" | "mcp" | "gmail";
export type ConfirmationStatus = "pending" | "confirmed" | "cancelled" | "expired";

export interface PendingConfirmationRow {
  id: string;
  user_id: string;
  source: ConfirmationSource;
  command_type: string;
  payload: Record<string, unknown>;
  preview: Record<string, unknown>;
  status: ConfirmationStatus;
  created_at: string;
  expires_at: string;
  confirmed_at: string | null;
  cancelled_at: string | null;
  /** MCP session that created the proposal; null for web, Spensa and Gmail. */
  mcp_session_id?: string | null;
  /** Outcome of a registry-executed MCP action. */
  execution_result?: { ok: boolean; code?: string; message?: string } | null;
}

export interface ProposeConfirmationInput {
  source: ConfirmationSource;
  commandType: string;
  payload: Record<string, unknown>;
  preview: Record<string, unknown>;
  expiresInMs: number;
  mcpSessionId?: string;
}

export async function proposeConfirmation(
  client: TypedSupabaseClient,
  userId: string,
  input: ProposeConfirmationInput,
): Promise<PendingConfirmationRow> {
  const expiresAt = new Date(Date.now() + input.expiresInMs).toISOString();
  const { data, error } = await client
    .from("pending_confirmations")
    .insert({
      user_id: userId,
      source: input.source,
      command_type: input.commandType,
      payload: input.payload as NonNullable<Json>,
      preview: input.preview as NonNullable<Json>,
      expires_at: expiresAt,
      ...(input.mcpSessionId ? { mcp_session_id: input.mcpSessionId } : {}),
    } as never)
    .select()
    .single();
  if (error) throw error;
  return data as PendingConfirmationRow;
}

export async function getPendingConfirmation(client: TypedSupabaseClient, userId: string, confirmationId: string): Promise<PendingConfirmationRow | null> {
  const { data, error } = await client
    .from("pending_confirmations")
    .select()
    .eq("id", confirmationId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  return data as PendingConfirmationRow | null;
}

/** Explicit user cancellation -- own RLS-scoped update, never a delete (preserves the audit trail, matching the "no delete policy" design). */
export async function cancelConfirmation(client: TypedSupabaseClient, userId: string, confirmationId: string): Promise<void> {
  const { error } = await client
    .from("pending_confirmations")
    .update({ status: "cancelled", cancelled_at: new Date().toISOString() })
    .eq("id", confirmationId)
    .eq("user_id", userId)
    .eq("status", "pending");
  if (error) throw error;
}

/**
 * MCP-originated cancellation. Same atomic pending-only update, additionally
 * scoped to proposals an MCP session created, so an MCP token cannot discard
 * Spensa/web proposals. Returns whether a row actually changed -- callers must
 * not report success for a no-op. Because the update is conditional on
 * status='pending', it cannot overwrite a row that web confirmation already
 * executed (confirm_command locks and flips the status in one transaction).
 */
export async function cancelMcpConfirmation(client: TypedSupabaseClient, userId: string, confirmationId: string, sessionId?: string): Promise<boolean> {
  let query = client
    .from("pending_confirmations")
    .update({ status: "cancelled", cancelled_at: new Date().toISOString() })
    .eq("id", confirmationId)
    .eq("user_id", userId)
    .eq("source", "mcp")
    .eq("status", "pending");
  // An MCP session may only cancel its own proposals; the web user may cancel any.
  if (sessionId) query = query.eq("mcp_session_id" as never, sessionId as never);
  const { data, error } = await query.select("id");
  if (error) throw error;
  return (data?.length ?? 0) > 0;
}

/**
 * Calls the `confirm_command` SECURITY DEFINER RPC -- see the migration for
 * the full atomicity/locking rationale. Returns the created record (a
 * transaction, budget, or goal, depending on command_type).
 *
 * The `confirmation_expired` case is the one rejection the RPC reports by
 * returning `{ error: "confirmation_expired" }` at HTTP 200 rather than by
 * raising a Postgres exception (see the migration's comment on that branch
 * for why an exception there would have silently undone its own
 * `status = 'expired'` update). This function is what re-normalizes that
 * one shape back into a thrown error, so every caller (confirmation.ts's
 * `confirmCommand`, which maps error codes via `extractErrorCode`) can keep
 * treating every rejection reason identically.
 */
export async function callConfirmCommand(client: TypedSupabaseClient, userId: string, confirmationId: string, actor: ConfirmationSource = "spensa"): Promise<Record<string, unknown>> {
  const pending = await getPendingConfirmation(client, userId, confirmationId);
  if (!pending) throw new Error("confirmation_not_found");
  let useItemizedExecutor = pending.command_type === "createItemizedTransaction";
  if (pending.command_type === "deleteTransaction" ||
      (pending.command_type === "updateTransaction" && Array.isArray(pending.payload.items))) {
    const transactionId = pending.payload.transactionId;
    if (typeof transactionId === "string") {
      const { data: transaction, error: lookupError } = await client
        .from("transactions")
        .select("is_itemized, refund_of_item_id, refund_event_id")
        .eq("id", transactionId)
        .eq("user_id", userId)
        .maybeSingle();
      if (lookupError) throw lookupError;
      if (pending.command_type === "deleteTransaction" && transaction?.refund_event_id) {
        const { data, error } = await client.rpc("confirm_refund_transaction_delete" as never, {
          p_user_id: userId,
          p_confirmation_id: confirmationId,
          p_actor: actor,
        } as never);
        if (error) throw error;
        const result = data as Record<string, unknown>;
        if (result && typeof result === "object" && typeof result.error === "string") {
          throw new Error(result.error);
        }
        return result;
      }
      useItemizedExecutor = Boolean(transaction?.is_itemized || transaction?.refund_of_item_id);
    }
  }
  const { data, error } = useItemizedExecutor
    ? await client.rpc("confirm_itemized_transaction", {
        p_user_id: userId,
        p_confirmation_id: confirmationId,
        p_actor: actor,
      })
    : await client.rpc("confirm_command", {
        p_user_id: userId,
        p_confirmation_id: confirmationId,
        p_actor: actor,
      });
  if (error) throw error;
  const result = data as Record<string, unknown>;
  if (result && typeof result === "object" && typeof result.error === "string") {
    throw new Error(result.error);
  }
  return result;
}

/**
 * Calls `confirm_mcp_command_service` — the service-role-only executor for
 * in-chat MCP proposal confirmation.  The DB function validates session
 * ownership, injects auth.uid(), and routes to the correct downstream
 * executor (confirm_command_pre_refund / confirm_itemized_transaction /
 * confirm_refund_transaction_delete).
 */
export async function callConfirmMcpCommand(
  client: TypedSupabaseClient,
  userId: string,
  sessionId: string,
  confirmationId: string,
  actor: ConfirmationSource = "spensa",
): Promise<Record<string, unknown>> {
  const { data, error } = await client.rpc("confirm_mcp_command_service" as never, {
    p_user_id: userId,
    p_session_id: sessionId,
    p_confirmation_id: confirmationId,
    p_actor: actor,
  } as never);
  if (error) throw error;
  const result = data as Record<string, unknown>;
  if (result && typeof result === "object" && typeof result.error === "string") {
    throw new Error(result.error);
  }
  return result;
}

/** MCP transfer execution is bound to a verified session and a human approval. */
export async function callConfirmApprovedMcpTransfer(
  client: TypedSupabaseClient,
  confirmationId: string,
  sessionId: string,
): Promise<Record<string, unknown>> {
  const { data, error } = await client.rpc("confirm_approved_mcp_transfer", {
    p_confirmation_id: confirmationId,
    p_session_id: sessionId,
  });
  if (error) throw error;
  const result = data as Record<string, unknown>;
  if (result && typeof result === "object" && typeof result.error === "string") {
    throw new Error(result.error);
  }
  return result;
}

/** List recent pending MCP confirmations for a user (for recovery/listing). */
export async function listMcpPendingConfirmations(
  client: TypedSupabaseClient,
  userId: string,
): Promise<PendingConfirmationRow[]> {
  const { data, error } = await client
    .from("pending_confirmations")
    .select()
    .eq("user_id", userId)
    .eq("source", "mcp")
    .eq("status", "pending")
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) throw error;
  return (data ?? []) as PendingConfirmationRow[];
}
