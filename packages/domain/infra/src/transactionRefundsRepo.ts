import type { Database } from "./generated/database.types.js";
import type { TypedSupabaseClient } from "./supabaseClients.js";

/**
 * Transaction refunds repository.
 *
 * Every refund/cancellation event is a row in the `transaction_refunds` table.
 * The application layer computes derived status from these rows; this repo
 * only handles raw CRUD + queries.
 */

export type TransactionRefundRow = Database["public"]["Tables"]["transaction_refunds"]["Row"];

export interface CreateRefundEventPatch {
  originalTransactionId: string;
  accountId: string;
  eventType: TransactionRefundRow["event_type"];
  amountMinor: number;
  status: TransactionRefundRow["status"];
  destinationType: TransactionRefundRow["destination_type"];
  occurredAt: string;
  note?: string | null;
  statementCreditId?: string | null;
}

/**
 * Inserts a refund event row. Returns the created row.
 */
export async function createRefundEvent(
  supabase: TypedSupabaseClient,
  userId: string,
  patch: CreateRefundEventPatch,
): Promise<TransactionRefundRow> {
  return recordRefundRpc(supabase, userId, patch);
}

/** Creates a refund through the authoritative atomic database lifecycle RPC. */
export async function recordRefundRpc(
  supabase: TypedSupabaseClient,
  userId: string,
  patch: CreateRefundEventPatch,
): Promise<TransactionRefundRow> {
  const { data, error } = await supabase.rpc("record_refund", {
    p_user_id: userId,
    p_original_transaction_id: patch.originalTransactionId,
    p_account_id: patch.accountId,
    p_event_type: patch.eventType,
    p_amount_minor: patch.amountMinor,
    p_status: patch.status,
    p_destination_type: patch.destinationType,
    p_occurred_at: patch.occurredAt,
    p_note: patch.note ?? undefined,
    p_create_statement_credit: false,
    p_reverse_smart_save: true,
  });
  if (error) throw error;
  if (!data || typeof data !== "object" || Array.isArray(data) || typeof data.refund_id !== "string") throw new Error("Refund RPC did not return its event id.");
  const refund = await getRefundEvent(supabase, userId, data.refund_id);
  if (!refund) throw new Error("Refund was recorded but could not be fetched.");
  return refund;
}

/** Transition (including completion effects) is performed atomically by SQL. */
export async function transitionRefundRpc(
  supabase: TypedSupabaseClient,
  userId: string,
  refundId: string,
  patch: Partial<{
    status: TransactionRefundRow["status"];
    account_id: string;
    amount_minor: number;
    destination_type: TransactionRefundRow["destination_type"];
    occurred_at: string;
    note: string | null;
  }>,
): Promise<TransactionRefundRow> {
  if (!patch.status) throw new Error("A refund transition requires a status.");
  const { error } = await supabase.rpc("transition_refund", {
    p_user_id: userId,
    p_refund_id: refundId,
    p_new_status: patch.status,
    p_amount_minor: patch.amount_minor ?? undefined,
    p_account_id: patch.account_id ?? undefined,
    p_destination_type: patch.destination_type ?? undefined,
    p_occurred_at: patch.occurred_at ?? undefined,
    p_note: patch.note ?? undefined,
  });
  if (error) throw error;
  const refund = await getRefundEvent(supabase, userId, refundId);
  if (!refund) throw new Error("Refund transition succeeded but could not be fetched.");
  return refund;
}

export async function reverseRefundRpc(
  supabase: TypedSupabaseClient,
  userId: string,
  refundId: string,
  note?: string | null,
): Promise<void> {
  const { error } = await supabase.rpc("reverse_refund", {
    p_user_id: userId,
    p_refund_id: refundId,
    p_note: note ?? undefined,
  });
  if (error) throw error;
}

/**
 * Updates fields on a refund event row. PATCH semantics — only supplied
 * fields change.
 */
export async function updateRefundEvent(
  supabase: TypedSupabaseClient,
  userId: string,
  refundId: string,
  patch: Partial<{
    status: TransactionRefundRow["status"];
    account_id: string;
    amount_minor: number;
    destination_type: TransactionRefundRow["destination_type"];
    occurred_at: string;
    note: string | null;
    reversed_by_refund_id: string | null;
  }>,
): Promise<TransactionRefundRow> {
  const current = await getRefundEvent(supabase, userId, refundId);
  if (!current) throw new Error("Refund event not found.");
  return transitionRefundRpc(supabase, userId, refundId, {
    status: patch.status ?? current.status,
    ...(patch.account_id !== undefined ? { account_id: patch.account_id } : {}),
    ...(patch.amount_minor !== undefined ? { amount_minor: patch.amount_minor } : {}),
    ...(patch.destination_type !== undefined ? { destination_type: patch.destination_type } : {}),
    ...(patch.occurred_at !== undefined ? { occurred_at: patch.occurred_at } : {}),
    ...(patch.note !== undefined ? { note: patch.note } : {}),
  });
}

/**
 * Soft-deletes a refund event.
 */
export async function deleteRefundEvent(
  supabase: TypedSupabaseClient,
  userId: string,
  refundId: string,
): Promise<void> {
  return deleteRefundRpc(supabase, userId, refundId);
}

export async function deleteRefundRpc(
  supabase: TypedSupabaseClient,
  userId: string,
  refundId: string,
): Promise<void> {
  const { error } = await supabase.rpc("delete_refund_event", {
    p_user_id: userId,
    p_refund_id: refundId,
  });
  if (error) throw error;
}

/**
 * Returns all non-deleted refund events for an original transaction.
 */
export async function listRefundEventsForTransaction(
  supabase: TypedSupabaseClient,
  userId: string,
  transactionId: string,
): Promise<TransactionRefundRow[]> {
  const { data, error } = await supabase
    .from("transaction_refunds")
    .select("*")
    .eq("user_id", userId)
    .eq("original_transaction_id", transactionId)
    .is("deleted_at", null)
    .order("created_at", { ascending: true });

  if (error) throw error;
  return (data ?? []);
}

/**
 * Returns a single refund event by ID.
 */
export async function getRefundEvent(
  supabase: TypedSupabaseClient,
  userId: string,
  refundId: string,
): Promise<TransactionRefundRow | null> {
  const { data, error } = await supabase
    .from("transaction_refunds")
    .select("*")
    .eq("id", refundId)
    .eq("user_id", userId)
    .maybeSingle();

  if (error) throw error;
  return data;
}

/**
 * Count active refund events for an original transaction (excludes voided + deleted).
 */
export async function countActiveRefundEvents(
  supabase: TypedSupabaseClient,
  userId: string,
  transactionId: string,
): Promise<number> {
  const { count, error } = await supabase
    .from("transaction_refunds")
    .select("*", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("original_transaction_id", transactionId)
    .is("deleted_at", null)
    .neq("status", "voided");

  if (error) throw error;
  return count ?? 0;
}

/**
 * Returns active (non-deleted, non-voided) refund events that could affect
 * balance, for a given transaction. Excludes `cancellation_no_refund` events
 * (which have no balance effect) and `cancellation_fee` events (fees are
 * informational, not refund money).
 */
export async function listActiveRefundMoneyEvents(
  supabase: TypedSupabaseClient,
  userId: string,
  transactionId: string,
): Promise<TransactionRefundRow[]> {
  const { data, error } = await supabase
    .from("transaction_refunds")
    .select("*")
    .eq("user_id", userId)
    .eq("original_transaction_id", transactionId)
    .is("deleted_at", null)
    .neq("status", "voided")
    .order("created_at", { ascending: true });

  if (error) throw error;
  return ((data ?? [])).filter(
    (r) => r.event_type !== "cancellation_fee" && r.event_type !== "cancellation_no_refund",
  );
}
