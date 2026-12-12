import { describe, it, expect } from "vitest";
import {
  deriveTransactionRefundStatus,
  computeRefundSummary,
  validateNewRefund,
  type RefundEvent,
} from "./refunds.js";

function event(overrides: Partial<RefundEvent> = {}): RefundEvent {
  return {
    id: "evt-1",
    userId: "user-1",
    originalTransactionId: "txn-1",
    accountId: "acct-1",
    eventType: "partial_refund",
    amountMinor: 0,
    status: "pending",
    destinationType: "same_account",
    occurredAt: "2026-12-01",
    note: null,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    deletedAt: null,
    ...overrides,
  };
}

describe("deriveTransactionRefundStatus", () => {
  it("returns cancellation_requested when events array is empty", () => {
    expect(deriveTransactionRefundStatus([])).toBe("cancellation_requested");
  });

  it("returns cancellation_requested when all events are voided", () => {
    const es = [event({ status: "voided" }), event({ status: "voided" })];
    expect(deriveTransactionRefundStatus(es)).toBe("cancellation_requested");
  });

  it("returns cancelled_no_refund when a cancellation_no_refund event is completed", () => {
    const es = [event({ eventType: "cancellation_no_refund", status: "completed" })];
    expect(deriveTransactionRefundStatus(es)).toBe("cancelled_no_refund");
  });

  it("returns refund_pending when events are pending only", () => {
    const es = [event({ eventType: "partial_refund", status: "pending", amountMinor: 150000 })];
    expect(deriveTransactionRefundStatus(es)).toBe("refund_pending");
  });

  it("returns refund_completed when events are all completed (refund types)", () => {
    const es = [event({ eventType: "full_refund", status: "completed", amountMinor: 150000 })];
    expect(deriveTransactionRefundStatus(es)).toBe("refund_completed");
  });

  it("returns refund_partial when some pending and some completed", () => {
    const es = [
      event({ eventType: "partial_refund", status: "completed", amountMinor: 100000 }),
      event({ eventType: "partial_refund", status: "pending", amountMinor: 50000 }),
    ];
    expect(deriveTransactionRefundStatus(es)).toBe("refund_partial");
  });

  it("returns refund_partial when some failed and some completed", () => {
    const es = [
      event({ eventType: "full_refund", status: "completed", amountMinor: 130000 }),
      event({ eventType: "partial_refund", status: "failed", amountMinor: 20000 }),
    ];
    expect(deriveTransactionRefundStatus(es)).toBe("refund_partial");
  });

  it("returns refund_failed when failed and no completed", () => {
    const es = [event({ eventType: "full_refund", status: "failed", amountMinor: 150000 })];
    expect(deriveTransactionRefundStatus(es)).toBe("refund_failed");
  });

  it("cancellation_fee events don't change status when mixed with completed refunds", () => {
    const es = [
      event({ eventType: "partial_refund", status: "completed", amountMinor: 130000 }),
      event({ eventType: "cancellation_fee", status: "completed", amountMinor: 20000 }),
    ];
    expect(deriveTransactionRefundStatus(es)).toBe("refund_completed");
  });
});

describe("computeRefundSummary", () => {
  it("computes full refund summary — net expense = 0", () => {
    const es = [event({ eventType: "full_refund", status: "completed", amountMinor: 150000 })];
    const summary = computeRefundSummary(150000, es, "refund_completed");
    expect(summary.totalRefundedMinor).toBe(150000);
    expect(summary.totalFeesMinor).toBe(0);
    expect(summary.remainingRefundableMinor).toBe(0);
    expect(summary.netExpenseMinor).toBe(0);
    expect(summary.isFullyProcessed).toBe(true);
  });

  it("computes partial refund — net expense reflects unrecovered amount", () => {
    const es = [event({ eventType: "partial_refund", status: "completed", amountMinor: 80000 })];
    const summary = computeRefundSummary(150000, es, "refund_partial");
    expect(summary.totalRefundedMinor).toBe(80000);
    expect(summary.remainingRefundableMinor).toBe(70000);
    expect(summary.netExpenseMinor).toBe(70000);
  });

  it("computes IRCTC example correctly — fee is NOT double-counted", () => {
    // Purchase ₹1,500. Cancellation fee ₹200. Refund received ₹1,300.
    // Net expense = ₹200 (the fee). feeMinor does NOT exist — amountMinor is the fee.
    const es = [
      event({ eventType: "partial_refund", status: "completed", amountMinor: 130000 }),
      event({ eventType: "cancellation_fee", status: "completed", amountMinor: 20000 }),
    ];
    const summary = computeRefundSummary(150000, es, "refund_completed");
    expect(summary.totalRefundedMinor).toBe(130000);
    // totalFeesMinor = 20000 (not 40000 — the double-count bug is fixed)
    expect(summary.totalFeesMinor).toBe(20000);
    // remainingRefundableMinor = max(0, 150000 - 130000) = 20000
    // The ₹20,000 is the net expense (the fee), not a refundable amount.
    // The caller is expected to check isFullyProcessed or display netExpenseMinor
    // for the net cost to the user.
    expect(summary.remainingRefundableMinor).toBe(20000);
    expect(summary.netExpenseMinor).toBe(20000);
    expect(summary.isFullyProcessed).toBe(true);
    expect(summary.summary).toContain("₹1,300 refunded");
  });

  it("computes multiple partial refunds correctly", () => {
    const es = [
      event({ eventType: "partial_refund", status: "completed", amountMinor: 80000 }),
      event({ eventType: "partial_refund", status: "completed", amountMinor: 50000 }),
      event({ eventType: "partial_refund", status: "completed", amountMinor: 20000 }),
    ];
    const summary = computeRefundSummary(150000, es, "refund_completed");
    expect(summary.totalRefundedMinor).toBe(150000);
    expect(summary.remainingRefundableMinor).toBe(0);
    expect(summary.netExpenseMinor).toBe(0);
    expect(summary.isFullyProcessed).toBe(true);
  });

  it("remaining is 0 for cancelled_no_refund", () => {
    const es = [event({ eventType: "cancellation_no_refund", status: "completed" })];
    const summary = computeRefundSummary(150000, es, "cancelled_no_refund");
    expect(summary.totalRefundedMinor).toBe(0);
    expect(summary.remainingRefundableMinor).toBe(0);
    expect(summary.netExpenseMinor).toBe(150000);
    expect(summary.isFullyProcessed).toBe(true);
  });

  it("pending refunds don't reduce remaining refundable", () => {
    const es = [event({ eventType: "full_refund", status: "pending", amountMinor: 150000 })];
    const summary = computeRefundSummary(150000, es, "refund_pending");
    expect(summary.totalRefundedMinor).toBe(0);
    expect(summary.remainingRefundableMinor).toBe(150000);
    expect(summary.netExpenseMinor).toBe(150000);
  });

  it("failed refunds don't affect remaining refundable", () => {
    const es = [event({ eventType: "full_refund", status: "failed", amountMinor: 150000 })];
    const summary = computeRefundSummary(150000, es, "refund_failed");
    expect(summary.totalRefundedMinor).toBe(0);
    expect(summary.remainingRefundableMinor).toBe(150000);
  });

  it("cancellation fee with no refund shows correct remaining refundable", () => {
    // Purchase ₹1,500, no refund, ₹200 cancellation fee
    const es = [event({ eventType: "cancellation_fee", status: "completed", amountMinor: 20000 })];
    const summary = computeRefundSummary(150000, es, "refund_completed");
    expect(summary.totalRefundedMinor).toBe(0);
    expect(summary.totalFeesMinor).toBe(20000);
    // The fee is NOT subtracted from remaining refundable
    expect(summary.remainingRefundableMinor).toBe(150000);
    expect(summary.netExpenseMinor).toBe(150000);
  });
});

describe("validateNewRefund", () => {
  it("allows first refund within limits", () => {
    const result = validateNewRefund(150000, [], 130000);
    expect(result.allowed).toBe(true);
    expect(result.maxRefundableMinor).toBe(150000);
  });

  it("rejects refund exceeding original amount", () => {
    const result = validateNewRefund(150000, [], 160000);
    expect(result.allowed).toBe(false);
  });

  it("rejects second refund after full refund completed", () => {
    const existing = [event({ eventType: "full_refund", status: "completed", amountMinor: 150000 })];
    const result = validateNewRefund(150000, existing, 50000);
    expect(result.allowed).toBe(false);
    expect(result.reason).toContain("already been recorded");
  });

  it("rejects refund after cancellation_no_refund", () => {
    const existing = [event({ eventType: "cancellation_no_refund", status: "completed" })];
    const result = validateNewRefund(150000, existing, 50000);
    expect(result.allowed).toBe(false);
  });

  it("allows partial refund after a cancellation_fee", () => {
    // Having a cancellation fee does NOT block further refunds
    const existing = [event({ eventType: "cancellation_fee", status: "completed", amountMinor: 20000 })];
    const result = validateNewRefund(150000, existing, 130000);
    expect(result.allowed).toBe(true);
    expect(result.maxRefundableMinor).toBe(150000);
  });

  it("correctly computes max refundable with existing partial refunds", () => {
    const existing = [event({ eventType: "partial_refund", status: "completed", amountMinor: 80000 })];
    const result = validateNewRefund(150000, existing, 70000);
    expect(result.allowed).toBe(true);
    expect(result.maxRefundableMinor).toBe(70000);
  });

  it("rejects refund exceeding remaining refundable", () => {
    const existing = [event({ eventType: "partial_refund", status: "completed", amountMinor: 100000 })];
    const result = validateNewRefund(150000, existing, 60000);
    expect(result.allowed).toBe(false);
  });

  it("pending refunds count toward the refund cap", () => {
    const existing = [event({ eventType: "partial_refund", status: "pending", amountMinor: 100000 })];
    const result = validateNewRefund(150000, existing, 60000);
    expect(result.allowed).toBe(false);
    expect(result.maxRefundableMinor).toBe(50000);
  });
});
