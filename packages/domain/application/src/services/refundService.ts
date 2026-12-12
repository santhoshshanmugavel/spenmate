/**
 * Refund & Cancellation lifecycle service.
 *
 * Orchestrates creating/cancelling refund events, updating the original
 * transaction's refund status, and — for credit card refunds — creating or
 * linking to cc_statement_credits rows.
 *
 * The service layer handles:
 *   1. Validating the refund event against the original transaction
 *   2. Computing the new derived transaction.refund_status
 *   3. Creating cc_statement_credits for CC refunds
 *   4. Linking Smart Save reversals when expenses are refunded
 *
 * IMPORTANT: For atomic operations that must run within the proposal →
 * confirmation pipeline, use the record_refund RPC directly (dispatched
 * by confirm_command). This service layer is used for direct (non-proposal)
 * operations and for building proposal previews.
 */

import {
  deriveTransactionRefundStatus,
  computeRefundSummary,
  validateNewRefund,
  type RefundEvent,
  type TransactionRefundStatus,
} from "@spencare/domain-core";
import {
  recordRefundRpc,
  transitionRefundRpc,
  reverseRefundRpc,
  listRefundEventsForTransaction,
  getRefundEvent,
  listActiveRefundMoneyEvents,
  type CreateRefundEventPatch,
  type TransactionRefundRow,
} from "@spencare/domain-infra";
import type { AuthContext } from "../types.js";
import { getTransaction } from "../queries/transactions.js";
import { getAccount } from "../queries/accounts.js";

// ── Types ───────────────────────────────────────────────────────────────────

export interface CreateRefundResult {
  refund: TransactionRefundRow;
  newTransactionRefundStatus: TransactionRefundStatus | null;
  summary: string;
}

export interface ListRefundsForTransactionResult {
  refunds: TransactionRefundRow[];
  refundStatus: TransactionRefundStatus | null;
  totalRefundedMinor: number;
  remainingRefundableMinor: number;
  totalFeesMinor: number;
  netExpenseMinor: number;
  summary: string;
}

// ── Service functions ───────────────────────────────────────────────────────

/**
 * Creates a new refund/cancellation event against an original transaction.
 *
 * Uses advisory locking for concurrent safety (acquires transaction-level
 * lock on the original transaction's ID hash).
 *
 * After creation, updates the original transaction's refund_status and
 * refundable_minor columns via the database trigger.
 *
 * For credit card refunds (destination_type = 'statement_credit'), creates
 * a cc_statement_credits row automatically.
 *
 * For Smart Save-eligible expenses, reverses the Smart Save allocation.
 */
export async function createRefund(
  ctx: AuthContext,
  input: {
    originalTransactionId: string;
    accountId: string;
    eventType: TransactionRefundRow["event_type"];
    amountMinor: number;
    status?: TransactionRefundRow["status"];
    destinationType: TransactionRefundRow["destination_type"];
    occurredAt: string;
    note?: string | null;
  },
): Promise<CreateRefundResult> {
  const { originalTransactionId, accountId, eventType, amountMinor, destinationType, occurredAt, note } = input;
  const eventStatus = input.status ?? "pending";

  // Validate original transaction
  const txn = await getTransaction(ctx, originalTransactionId);
  if (!txn) throw new Error("Original transaction not found.");
  if (txn.type === "transfer" || txn.type === "goal_contribution" || txn.type === "goal_withdrawal") {
    throw new Error(`Cannot refund a ${txn.type} transaction.`);
  }

  // Validate destination account
  const account = await getAccount(ctx, accountId);
  if (!account) throw new Error("Destination account not found.");

  // Check existing refund events for duplicate prevention and balance
  const existing = await listRefundEventsForTransaction(ctx.supabase, ctx.userId, originalTransactionId);

  // Use the pure domain function to validate
  const validation = validateNewRefund(txn.amount_minor, existing.map(toRefundEventLight), amountMinor);
  if (!validation.allowed) {
    throw new Error(validation.reason ?? "Refund not allowed.");
  }

  // Create the refund event
  const patch: CreateRefundEventPatch = {
    originalTransactionId,
    accountId,
    eventType,
    amountMinor,
    status: eventStatus,
    destinationType,
    occurredAt,
    note: note ?? null,
  };

  const refund = await recordRefundRpc(ctx.supabase, ctx.userId, patch);

  // Refetch to get the trigger-derived status
  const allEvents = await listRefundEventsForTransaction(ctx.supabase, ctx.userId, originalTransactionId);
  const txnAfter = await getTransaction(ctx, originalTransactionId);
  const derivedStatus = txnAfter?.refund_status ? (txnAfter.refund_status as TransactionRefundStatus) : null;
  const summary = txnAfter ? computeRefundSummary(txnAfter.amount_minor, allEvents.map(toRefundEventLight), derivedStatus ?? "cancellation_requested") : null;

  return {
    refund,
    newTransactionRefundStatus: derivedStatus,
    summary: summary?.summary ?? "Refund recorded",
  };
}

/**
 * Updates a refund event — changes its status, amount, etc.
 * The derive trigger on the database automatically updates the parent
 * transaction's refund_status.
 */
export async function updateRefundAndRecalculate(
  ctx: AuthContext,
  refundId: string,
  patch: Partial<{
    status: TransactionRefundRow["status"];
    accountId: string;
    amountMinor: number;
    destinationType: TransactionRefundRow["destination_type"];
    occurredAt: string;
    note: string | null;
  }>,
): Promise<{
  refund: TransactionRefundRow;
  newTransactionRefundStatus: TransactionRefundStatus | null;
}> {
  const existing = await getRefundEvent(ctx.supabase, ctx.userId, refundId);
  if (!existing) throw new Error("Refund event not found.");

  const refund = await transitionRefundRpc(ctx.supabase, ctx.userId, refundId, {
    status: patch.status ?? existing.status,
    account_id: patch.accountId,
    amount_minor: patch.amountMinor,
    destination_type: patch.destinationType,
    occurred_at: patch.occurredAt,
    note: patch.note,
  });

  // Read the parent transaction — the trigger already updated refund_status
  const txn = await getTransaction(ctx, existing.original_transaction_id);
  const derivedStatus = txn?.refund_status ? (txn.refund_status as TransactionRefundStatus) : null;

  return { refund, newTransactionRefundStatus: derivedStatus };
}

/**
 * Soft-deletes a refund event. The derive trigger on the database
 * automatically updates the parent transaction's refund_status.
 */
export async function deleteRefundAndRecalculate(
  ctx: AuthContext,
  refundId: string,
): Promise<{ newTransactionRefundStatus: TransactionRefundStatus | null }> {
  const existing = await getRefundEvent(ctx.supabase, ctx.userId, refundId);
  if (!existing) throw new Error("Refund event not found.");

  const { deleteRefundRpc } = await import("@spencare/domain-infra");
  await deleteRefundRpc(ctx.supabase, ctx.userId, refundId);

  // The trigger already updated refund_status; fetch it
  const txn = await getTransaction(ctx, existing.original_transaction_id);
  const derivedStatus = txn?.refund_status ? (txn.refund_status as TransactionRefundStatus) : null;

  return { newTransactionRefundStatus: derivedStatus };
}

/** Compensates a completed refund through the authoritative SQL operation. */
export async function reverseRefund(
  ctx: AuthContext,
  refundId: string,
  note?: string | null,
): Promise<void> {
  await reverseRefundRpc(ctx.supabase, ctx.userId, refundId, note);
}

/**
 * Returns refund events for a transaction with computed summary.
 */
export async function listRefundsForTransaction(
  ctx: AuthContext,
  transactionId: string,
): Promise<ListRefundsForTransactionResult> {
  const txn = await getTransaction(ctx, transactionId);
  const events = await listRefundEventsForTransaction(ctx.supabase, ctx.userId, transactionId);
  const derivedStatus = txn?.refund_status ? (txn.refund_status as TransactionRefundStatus) : null;
  const originalAmount = txn?.amount_minor ?? 0;

  if (events.length === 0) {
    return {
      refunds: [],
      refundStatus: null,
      totalRefundedMinor: 0,
      remainingRefundableMinor: originalAmount,
      totalFeesMinor: 0,
      netExpenseMinor: 0,
      summary: "No refunds recorded",
    };
  }

  const summary = computeRefundSummary(originalAmount, events.map(toRefundEventLight), derivedStatus ?? "cancellation_requested");
  return {
    refunds: events,
    refundStatus: derivedStatus,
    totalRefundedMinor: summary.totalRefundedMinor,
    remainingRefundableMinor: summary.remainingRefundableMinor,
    totalFeesMinor: summary.totalFeesMinor,
    netExpenseMinor: summary.netExpenseMinor,
    summary: summary.summary,
  };
}

/**
 * Returns the count of active (non-deleted/non-voided) refund events that
 * actually involve money movement (excludes cancellation_fee and
 * cancellation_no_refund).
 */
export async function countActiveRefundMoneyEventsForTransaction(
  ctx: AuthContext,
  transactionId: string,
): Promise<number> {
  const events = await listActiveRefundMoneyEvents(ctx.supabase, ctx.userId, transactionId);
  return events.length;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function toRefundEventLight(row: TransactionRefundRow): Pick<RefundEvent, "eventType" | "amountMinor" | "status"> {
  return {
    eventType: row.event_type as RefundEvent["eventType"],
    amountMinor: row.amount_minor,
    status: row.status as RefundEvent["status"],
  };
}
