import { describe, expect, it } from "vitest";
import { Money } from "./Money.js";
import {
  canTransitionLoan,
  deriveInstallmentStatus,
  installmentOutstanding,
  mapLegacyLoanStatus,
  transitionInstallment,
  transitionLoan,
} from "./loanLifecycle.js";
import type { LoanClosureEvidence } from "./loanTypes.js";

const INR = "INR";
const m = (minor: number) => Money.fromMinorUnits(BigInt(minor), INR);

const lenderEvidence: LoanClosureEvidence = {
  kind: "lender_confirmation",
  reference: "HDFC-NOC-1",
  verifiedAt: "2026-01-15",
};
const attestation: LoanClosureEvidence = {
  kind: "user_attestation",
  verifiedAt: "2026-01-15",
};

describe("loan lifecycle", () => {
  it("activates a draft", () => {
    const result = transitionLoan("draft", "activate");
    expect(result.ok && result.value).toBe("active");
  });

  it("rejects an invalid transition", () => {
    const result = transitionLoan("closed", "pause");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("invalid_transition");
  });

  it("moves a final repayment to unconfirmed, never to closed", () => {
    const result = transitionLoan("active", "record_final_repayment");
    expect(result.ok && result.value).toBe("repayment_complete_unconfirmed");
  });

  it("refuses closure without evidence", () => {
    const result = transitionLoan("repayment_complete_unconfirmed", "confirm_closure");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("closure_evidence_required");
  });

  it("refuses closure on user attestation alone", () => {
    const result = transitionLoan("repayment_complete_unconfirmed", "confirm_closure", {
      closureEvidence: attestation,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("closure_evidence_required");
  });

  it("closes with lender-facing evidence", () => {
    const result = transitionLoan("repayment_complete_unconfirmed", "confirm_closure", {
      closureEvidence: lenderEvidence,
    });
    expect(result.ok && result.value).toBe("closed");
  });

  it("reopens a closed loan", () => {
    const result = transitionLoan("closed", "reopen");
    expect(result.ok && result.value).toBe("active");
  });

  it("archives and stays terminal", () => {
    const archived = transitionLoan("closed", "archive");
    expect(archived.ok && archived.value).toBe("archived");
    expect(canTransitionLoan("archived", "activate")).toBe(false);
  });
});

describe("installment state", () => {
  const ctx = {
    amount: m(10_000),
    paidAmount: m(0),
    dueDate: "2026-01-10",
    asOfDate: "2026-01-05",
  };

  it("derives upcoming before the due date", () => {
    const result = deriveInstallmentStatus(ctx);
    expect(result.ok && result.value).toBe("upcoming");
  });

  it("derives due on the due date", () => {
    const result = deriveInstallmentStatus({ ...ctx, asOfDate: "2026-01-10" });
    expect(result.ok && result.value).toBe("due");
  });

  it("lets lateness dominate a partial payment", () => {
    const result = deriveInstallmentStatus({
      ...ctx,
      paidAmount: m(4_000),
      asOfDate: "2026-01-20",
    });
    expect(result.ok && result.value).toBe("overdue");
  });

  it("derives partially_paid when on time", () => {
    const result = deriveInstallmentStatus({ ...ctx, paidAmount: m(4_000) });
    expect(result.ok && result.value).toBe("partially_paid");
  });

  it("derives paid only when fully paid", () => {
    const result = deriveInstallmentStatus({ ...ctx, paidAmount: m(10_000) });
    expect(result.ok && result.value).toBe("paid");
  });

  it("derives waived regardless of dates", () => {
    const result = deriveInstallmentStatus({ ...ctx, waived: true, asOfDate: "2026-02-01" });
    expect(result.ok && result.value).toBe("waived");
  });

  it("rejects a paid amount above the installment", () => {
    const result = deriveInstallmentStatus({ ...ctx, paidAmount: m(10_001) });
    expect(result.ok).toBe(false);
  });

  it("never marks an underpaid installment paid when recording a payment", () => {
    const result = transitionInstallment("due", "record_payment", { ...ctx, paidAmount: m(9_999) });
    expect(result.ok && result.value).toBe("partially_paid");
  });

  it("reverses a paid installment to corrected, then recomputes from the remaining amount", () => {
    const reversed = transitionInstallment("paid", "reverse_payment", ctx);
    expect(reversed.ok && reversed.value).toBe("corrected");

    const recomputed = transitionInstallment("corrected", "recompute", {
      ...ctx,
      paidAmount: m(0),
      asOfDate: "2026-01-20",
    });
    expect(recomputed.ok && recomputed.value).toBe("overdue");
  });

  it("refuses to reverse an unpaid installment", () => {
    const result = transitionInstallment("upcoming", "reverse_payment", ctx);
    expect(result.ok).toBe(false);
  });

  it("computes the outstanding amount without going negative", () => {
    expect(installmentOutstanding(m(10_000), m(4_000)).equals(m(6_000))).toBe(true);
    expect(installmentOutstanding(m(10_000), m(10_000)).isZero()).toBe(true);
  });
});

describe("legacy status mapping", () => {
  it("maps completed to unconfirmed -- never closed without evidence", () => {
    expect(mapLegacyLoanStatus("active")).toBe("active");
    expect(mapLegacyLoanStatus("completed")).toBe("repayment_complete_unconfirmed");
    expect(mapLegacyLoanStatus("cancelled")).toBe("cancelled");
  });
});

describe("installment input safety", () => {
  const ctx = {
    amount: m(10_000),
    paidAmount: m(0),
    dueDate: "2026-01-10",
    asOfDate: "2026-01-20",
  };

  it("rejects impossible calendar dates", () => {
    const result = deriveInstallmentStatus({ ...ctx, asOfDate: "2026-02-30" });
    expect(result.ok).toBe(false);
  });

  it("does not reverse an overdue installment that has no payment", () => {
    const result = transitionInstallment("overdue", "reverse_payment", ctx);
    expect(result.ok).toBe(false);
  });

  it("reverses an overdue installment that has a payment", () => {
    const result = transitionInstallment("overdue", "reverse_payment", { ...ctx, paidAmount: m(1_000) });
    expect(result.ok && result.value).toBe("corrected");
  });
});
