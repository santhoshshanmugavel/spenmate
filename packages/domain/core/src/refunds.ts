/**
 * Refund & Cancellation Lifecycle — pure domain types and calculations.
 *
 * Defines the state machine for transaction cancellations and refunds.
 * A transaction moves through lifecycle states when the user cancels a
 * purchase, requests a refund, or receives money back.
 *
 * Key invariant: a cancellation (the user's intent) and a refund (the
 * actual money movement back to the user) are SEPARATE events. A
 * cancellation NEVER automatically implies a refund has been received.
 *
 * Financial rules:
 *   - Net expense = original purchase amount − total refunds received
 *   - A cancellation fee is NOT subtracted again from net expense — it
 *     IS the net expense when the refund amount equals the expected amount
 *     after fees.
 *   - Example (IRCTC): purchase ₹1,500, cancellation fee ₹200, expected
 *     refund ₹1,300, refund received ₹1,300 → net expense = ₹200.
 *     The fee is already embedded in the difference between original and
 *     refund; subtracting it again would double-count.
 *   - `remainingRefundableMinor` = max(0, original − total completed refunds)
 *     Fees do not affect this — they represent money already lost, not
 *     money still receivable.
 *
 * This model supports:
 *   - Full cancellation + full refund
 *   - Partial refunds (multiple incremental refunds)
 *   - Cancellation without refund (e.g. forfeited deposit)
 *   - Cancellation with processing fee (refund < original amount)
 *   - Refund pending → completed / failed lifecycle
 *   - Refund credited to a different account than the original purchase
 */

// ────────────────────────────────────────────────────────────────────────────
//  Enums & types
// ────────────────────────────────────────────────────────────────────────────

/**
 * Top-level refund status on a transaction row.
 * `null` means the transaction has never been involved in a refund/cancellation.
 */
export type TransactionRefundStatus =
  | "cancellation_requested"  // User asked to cancel; no money moved yet
  | "cancellation_confirmed"  // Cancellation confirmed; refund may or may not follow
  | "cancelled_no_refund"     // Cancelled with no money returned (forfeit)
  | "refund_pending"          // Refund initiated but not yet received
  | "refund_partial"          // Some money returned, some still pending or lost
  | "refund_completed"        // Full refund received
  | "refund_failed";          // Refund attempted but reversed/failed

/**
 * Individual refund event status — the granular state of ONE refund record
 * against an original transaction.
 */
export type RefundEventStatus =
  | "pending"     // Initiated, awaiting receipt
  | "completed"   // Successfully received
  | "failed"      // Attempt failed or was reversed
  | "voided";     // User voided the refund record

/**
 * Refund event type — what kind of financial event this is.
 *
 * `full_refund` / `partial_refund`: money actually returned to the user.
 *   `amountMinor` = the amount received.
 *
 * `cancellation_fee`: a fee charged as part of a cancellation.
 *   `amountMinor` = the fee amount (a real expense to the user).
 *   This event does NOT represent money flowing back — it represents
 *   money the user forfeited. The corresponding refund (if any) is
 *   a separate `partial_refund` event.
 *
 * `cancellation_no_refund`: cancelled with zero money returned.
 *   `amountMinor` is always 0; the entire original amount is forfeit.
 */
export type RefundEventType =
  | "full_refund"              // 100% of original amount returned
  | "partial_refund"           // Partial amount returned
  | "cancellation_fee"         // Fee charged — a real expense (no money returned)
  | "cancellation_no_refund";  // Cancelled with no money back; entire amount forfeit

/**
 * The account where the refund was received.
 */
export type RefundDestinationType =
  | "same_account"      // Refund credited to the same account as the purchase
  | "different_account"  // Refund credited to a different account
  | "statement_credit"; // Refund became a credit card statement credit

// ────────────────────────────────────────────────────────────────────────────
//  Input / output types
// ────────────────────────────────────────────────────────────────────────────

export interface RefundEventInput {
  /** ID of the original transaction being refunded */
  originalTransactionId: string;
  /** Account receiving the refund */
  accountId: string;
  /** Type of refund event */
  eventType: RefundEventType;
  /** Amount refunded (actual money received), in minor units.
   *  For cancellation_fee: the fee amount (a real expense).
   *  For cancellation_no_refund: always 0. */
  amountMinor: number;
  /** Current status of this refund event */
  status: RefundEventStatus;
  /** Where the refund was received */
  destinationType: RefundDestinationType;
  /** When the refund was received (or is expected) */
  occurredAt: string;
  /** Optional note */
  note?: string | null;
}

export interface RefundEvent {
  id: string;
  userId: string;
  originalTransactionId: string;
  accountId: string;
  eventType: RefundEventType;
  amountMinor: number;
  status: RefundEventStatus;
  destinationType: RefundDestinationType;
  occurredAt: string;
  note: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface RefundSummary {
  /** The aggregated status from all refund events */
  refundStatus: TransactionRefundStatus;
  /** Total amount refunded so far (sum of completed refunds), minor units.
   *  Does NOT include cancellation fees — those are expenses, not refunds. */
  totalRefundedMinor: number;
  /** Total cancellation fees charged, minor units. Informational only —
   *  does NOT affect remaining refundable. */
  totalFeesMinor: number;
  /** Amount still refundable (original − total refunded), minor units.
   *  0 when fully refunded, cancelled, or forfeit.
   *  Cancellation fees do NOT reduce this — the fee is money already lost,
   *  not money still receivable. */
  remainingRefundableMinor: number;
  /** Net expense incurred: original − total refunded (minor units).
   *  Represents what the user actually lost after all refunds.
   *  When a cancellation fee exists, it equals the net expense
   *  (the fee IS the unrecovered portion). */
  netExpenseMinor: number;
  /** Number of individual refund events */
  eventCount: number;
  /** Number of pending refund events */
  pendingCount: number;
  /** Whether the original transaction has been fully processed */
  isFullyProcessed: boolean;
  /** Human-readable explanation */
  summary: string;
}

/**
 * Result of checking whether a new refund can be created.
 */
export interface RefundValidationResult {
  /** Whether the proposed refund is allowed */
  allowed: boolean;
  /** The maximum additional refundable amount, minor units */
  maxRefundableMinor: number;
  /** Reason for rejection, or null if allowed */
  reason: string | null;
}

// ────────────────────────────────────────────────────────────────────────────
//  Pure calculations
// ────────────────────────────────────────────────────────────────────────────

/**
 * Derives the top-level TransactionRefundStatus from a set of refund events.
 * Pure function — no IO, no side effects.
 */
export function deriveTransactionRefundStatus(
  events: readonly Pick<RefundEvent, "eventType" | "status">[],
): TransactionRefundStatus {
  if (events.length === 0) return "cancellation_requested";

  const hasPending = events.some((e) => e.status === "pending");
  const hasFailed = events.some((e) => e.status === "failed");
  const hasCompleted = events.some((e) => e.status === "completed");

  // All voided → effectively cancelled
  if (events.every((e) => e.status === "voided")) return "cancellation_requested";

  // Was there a confirmed cancellation (no-refund type)?
  const hasCancellationNoRefund = events.some(
    (e) => e.eventType === "cancellation_no_refund" && e.status === "completed",
  );
  if (hasCancellationNoRefund) return "cancelled_no_refund";

  if (hasPending && hasCompleted) return "refund_partial";
  if (hasPending) return "refund_pending";
  if (hasFailed && hasCompleted) return "refund_partial";
  if (hasFailed && !hasCompleted) return "refund_failed";

  // All completed — callers pass through computeRefundSummary
  // to determine full vs partial by comparing amounts.
  return "refund_completed";
}

/**
 * Validates whether a new refund can be created against an existing set
 * of refund events. Pure function — no IO.
 *
 * Rules:
 *   - A completed `full_refund` already exists → no more refunds allowed
 *   - `cancellation_no_refund` completed → no refunds allowed
 *   - Sum of completed/pending refunds + proposed ≤ original amount
 *   - Cancellation fees don't count toward the refund cap
 */
export function validateNewRefund(
  originalAmountMinor: number,
  existingEvents: readonly Pick<RefundEvent, "eventType" | "status" | "amountMinor">[],
  proposedAmountMinor: number,
): RefundValidationResult {
  // Check for terminal states
  const hasCompletedFullRefund = existingEvents.some(
    (e) => e.eventType === "full_refund" && e.status === "completed",
  );
  if (hasCompletedFullRefund) {
    return { allowed: false, maxRefundableMinor: 0, reason: "A full refund has already been recorded." };
  }

  const hasCancellationNoRefund = existingEvents.some(
    (e) => e.eventType === "cancellation_no_refund" && e.status === "completed",
  );
  if (hasCancellationNoRefund) {
    return { allowed: false, maxRefundableMinor: 0, reason: "Cancelled with no refund — no further refunds possible." };
  }

  // Sum completed and pending refund amounts (NOT cancellation_fee — fees
  // are expenses, not refunds that reduce the refundable pool).
  const totalExistingRefundMinor = existingEvents
    .filter((e) => (e.status === "completed" || e.status === "pending") && e.eventType !== "cancellation_fee")
    .reduce((s, e) => s + e.amountMinor, 0);

  const maxRefundableMinor = Math.max(0, originalAmountMinor - totalExistingRefundMinor);

  if (proposedAmountMinor > maxRefundableMinor) {
    return {
      allowed: false,
      maxRefundableMinor,
      reason: `Proposed refund (${proposedAmountMinor}) exceeds remaining refundable amount (${maxRefundableMinor}).`,
    };
  }

  return { allowed: true, maxRefundableMinor, reason: null };
}

/**
 * Computes the full financial summary of all refund events against one
 * original transaction. Pure function.
 *
 * Financial rules applied:
 *   - totalRefundedMinor = sum of completed full_refund + partial_refund amounts
 *   - totalFeesMinor = sum of completed cancellation_fee amounts (informational only)
 *   - remainingRefundableMinor = max(0, original − total refunded)
 *     Fees do NOT reduce this — they represent money already forfeited.
 *   - netExpenseMinor = original − total refunded
 *     For the IRCTC example (purchase ₹1,500, refund ₹1,300): net = ₹200
 *     The ₹200 cancellation fee IS the ₹200 net expense, not a separate deduction.
 *   - isFullyProcessed = no more money expected (completed full refund,
 *     cancelled_no_refund, or partial with remaining = 0 and no pending events)
 */
export function computeRefundSummary(
  originalAmountMinor: number,
  events: readonly Pick<RefundEvent, "eventType" | "status" | "amountMinor">[],
  topLevelStatus: TransactionRefundStatus,
): RefundSummary {
  const completedRefunds = events.filter(
    (e) => e.status === "completed" && (e.eventType === "full_refund" || e.eventType === "partial_refund"),
  );
  const completedFees = events.filter(
    (e) => e.status === "completed" && e.eventType === "cancellation_fee",
  );
  const pendingEvents = events.filter((e) => e.status === "pending");

  const totalRefundedMinor = completedRefunds.reduce((s, e) => s + e.amountMinor, 0);
  // cancellation_fee has only amountMinor — the fee amount per se.
  // feeMinor was removed — it was redundant.
  const totalFeesMinor = completedFees.reduce((s, e) => s + e.amountMinor, 0);

  // A cancellation_no_refund event makes the entire amount non-refundable.
  const isForfeit = topLevelStatus === "cancelled_no_refund";
  const remainingRefundableMinor = isForfeit
    ? 0
    : Math.max(0, originalAmountMinor - totalRefundedMinor);

  const netExpenseMinor = originalAmountMinor - totalRefundedMinor;

  const isFullyProcessed =
    topLevelStatus === "refund_completed" ||
    topLevelStatus === "cancelled_no_refund" ||
    (topLevelStatus === "refund_partial" &&
      remainingRefundableMinor === 0 &&
      pendingEvents.length === 0);

  const summary = buildRefundSummaryText(originalAmountMinor, totalRefundedMinor, totalFeesMinor, netExpenseMinor, topLevelStatus);

  return {
    refundStatus: topLevelStatus,
    totalRefundedMinor,
    totalFeesMinor,
    remainingRefundableMinor,
    netExpenseMinor,
    eventCount: events.length,
    pendingCount: pendingEvents.length,
    isFullyProcessed,
    summary,
  };
}

function buildRefundSummaryText(
  originalMinor: number,
  refundedMinor: number,
  feesMinor: number,
  netExpenseMinor: number,
  status: TransactionRefundStatus,
): string {
  if (status === "cancellation_requested") return "Cancellation requested";
  if (status === "cancellation_confirmed") return "Cancellation confirmed";
  if (status === "cancelled_no_refund") return "Cancelled — no refund issued";
  if (status === "refund_pending") return "Refund pending";
  if (status === "refund_failed") return "Refund attempt failed";

  const parts: string[] = [];
  if (refundedMinor > 0) parts.push(formatRefundAmount(refundedMinor) + " refunded");
  if (feesMinor > 0) parts.push(formatRefundAmount(feesMinor) + " cancellation fee");

  if (status === "refund_completed") return parts.join(", ") || "Refund completed";

  if (status === "refund_partial") {
    const unrecovered = originalMinor - refundedMinor;
    if (unrecovered > 0) {
      return (parts.join(", ") || "Partial refund") + " — ₹" + formatNumber(unrecovered / 100) + " net expense";
    }
    return parts.join(", ") || "Partial refund — fully recovered";
  }

  return "Refund in progress";
}

function formatRefundAmount(amountMinor: number): string {
  return "₹" + formatNumber(amountMinor / 100);
}

function formatNumber(n: number): string {
  return n.toLocaleString("en-IN", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
}
