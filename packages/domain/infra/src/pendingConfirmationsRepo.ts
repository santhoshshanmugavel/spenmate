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
  /** The MCP session that proposed this action, when source is 'mcp'. */
  session_id?: string | null;
}

export interface ProposeConfirmationInput {
  source: ConfirmationSource;
  commandType: string;
  payload: Record<string, unknown>;
  preview: Record<string, unknown>;
  expiresInMs: number;
  /**
   * The token-resolved MCP session for an MCP-originated proposal. Supplied by
   * the application layer from ctx.mcpSessionId -- never from client input --
   * so the proposal itself records which session is accountable for it.
   */
  sessionId?: string;
}

export async function proposeConfirmation(
  client: TypedSupabaseClient,
  userId: string,
  input: ProposeConfirmationInput,
): Promise<PendingConfirmationRow> {
  const expiresAt = new Date(Date.now() + input.expiresInMs).toISOString();
  const insertPayload: Record<string, unknown> = {
    user_id: userId,
    source: input.source,
    command_type: input.commandType,
    payload: input.payload as NonNullable<Json>,
    preview: input.preview as NonNullable<Json>,
    expires_at: expiresAt,
    // session_id is added by a later migration than the generated types know
    // about, so the insert payload is passed through untyped (same pattern as
    // the RPCs below). Omitted entirely for non-MCP proposals.
    ...(input.sessionId ? { session_id: input.sessionId } : {}),
  };
  const { data, error } = await client
    .from("pending_confirmations")
    .insert(insertPayload as never)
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

/**
 * Mints a single-use, expiring approval for an MCP proposal after comparing
 * the exact payload the user was shown against the stored one. Authenticated
 * caller only -- the RPC resolves the user from auth.uid(), so userId is never
 * passed from the application.
 */
export async function mintMcpApproval(
  client: TypedSupabaseClient,
  confirmationId: string,
  expectedPayload: Record<string, unknown>,
): Promise<string> {
  const { data, error } = await client.rpc("mint_mcp_approval" as never, {
    p_confirmation_id: confirmationId,
    p_expected_payload: expectedPayload,
  } as never);
  if (error) throw error;
  return data as unknown as string;
}

/** Executes an approved MCP proposal. Service-role caller only; the RPC re-verifies the approval. */
export async function executeMcpApproval(
  client: TypedSupabaseClient,
  confirmationId: string,
): Promise<Record<string, unknown>> {
  const { data, error } = await client.rpc("execute_mcp_approval" as never, {
    p_confirmation_id: confirmationId,
  } as never);
  if (error) throw error;
  const result = data as Record<string, unknown>;
  if (result && typeof result === "object" && typeof result.error === "string") {
    throw new Error(result.error);
  }
  return result;
}

/** Cancels the authenticated user's own pending MCP proposal. */
export async function cancelMcpProposal(
  client: TypedSupabaseClient,
  confirmationId: string,
): Promise<void> {
  const { error } = await client.rpc("cancel_mcp_proposal" as never, {
    p_confirmation_id: confirmationId,
  } as never);
  if (error) throw error;
}
