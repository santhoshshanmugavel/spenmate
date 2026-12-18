/**
 * Loans lifecycle state machines.
 *
 * Two states are deliberately separate:
 *   - Loan lifecycle (`LoanLifecycleStatus`) describes the loan as a whole.
 *   - Installment state (`InstallmentStatus`) describes one scheduled payment.
 *
 * A loan is not "closed" because its last installment was recorded as paid.
 * Closure requires reliable lender-facing evidence. A reversed payment must
 * never silently leave an installment counted as paid.
 *
 * All functions are pure and take explicit dates -- no dependence on the
 * machine clock.
 */

import { Money } from "./Money.js";
import {
  fail,
  isReliableClosureEvidence,
  isValidIsoDate,
  ok,
  type InstallmentStatus,
  type LoanClosureEvidence,
  type LoanLifecycleStatus,
  type Result,
} from "./loanTypes.js";

// ── Loan lifecycle ─────────────────────────────────────────────────────────

export type LoanLifecycleEvent =
  | "activate"
  | "pause"
  | "resume"
  | "record_final_repayment"
  | "confirm_closure"
  | "reopen"
  | "write_off"
  | "cancel"
  | "archive";

export interface LoanTransitionContext {
  readonly closureEvidence?: LoanClosureEvidence;
}

const LOAN_TRANSITIONS: Readonly<
  Record<LoanLifecycleStatus, Readonly<Partial<Record<LoanLifecycleEvent, LoanLifecycleStatus>>>>
> = {
  draft: { activate: "active", cancel: "cancelled", archive: "archived" },
  active: {
    pause: "paused",
    record_final_repayment: "repayment_complete_unconfirmed",
    write_off: "written_off",
    cancel: "cancelled",
    archive: "archived",
  },
  paused: { resume: "active", write_off: "written_off", cancel: "cancelled", archive: "archived" },
  repayment_complete_unconfirmed: { confirm_closure: "closed", reopen: "active", archive: "archived" },
  closed: { reopen: "active", archive: "archived" },
  written_off: { archive: "archived", reopen: "active" },
  cancelled: { archive: "archived" },
  archived: {},
};

/**
 * Applies one lifecycle event.
 *
 * `confirm_closure` only succeeds with reliable closure evidence
 * (`lender_confirmation`, `lender_statement`, `no_objection_certificate`);
 * `user_attestation` alone is rejected.
 */
export function transitionLoan(
  current: LoanLifecycleStatus,
  event: LoanLifecycleEvent,
  context: LoanTransitionContext = {},
): Result<LoanLifecycleStatus> {
  if (event === "confirm_closure") {
    if (context.closureEvidence === undefined || !isReliableClosureEvidence(context.closureEvidence)) {
      return fail("closure_evidence_required", "Closing a loan requires reliable lender-facing evidence", {
        evidenceKind: context.closureEvidence?.kind ?? null,
      });
    }
  }
  const next = LOAN_TRANSITIONS[current][event];
  if (next === undefined) {
    return fail("invalid_transition", `Loan cannot transition from "${current}" via "${event}"`, {
      from: current,
      event,
    });
  }
  return ok(next);
}

/** True when the event is legal from the current state (evidence not checked). */
export function canTransitionLoan(current: LoanLifecycleStatus, event: LoanLifecycleEvent): boolean {
  return LOAN_TRANSITIONS[current][event] !== undefined;
}

/**
 * Maps the legacy `loan_status` enum. `completed` deliberately maps to
 * `repayment_complete_unconfirmed`: the legacy tracker had no closure
 * evidence, so it can never authorize `closed`.
 */
export function mapLegacyLoanStatus(
  legacy: "active" | "completed" | "cancelled",
): LoanLifecycleStatus {
  switch (legacy) {
    case "active":
      return "active";
    case "completed":
      return "repayment_complete_unconfirmed";
    case "cancelled":
      return "cancelled";
  }
}

// ── Installment state ──────────────────────────────────────────────────────

export interface InstallmentStateContext {
  readonly amount: Money;
  readonly paidAmount: Money;
  /** ISO date YYYY-MM-DD. */
  readonly dueDate: string;
  /** ISO date YYYY-MM-DD used instead of the machine clock. */
  readonly asOfDate: string;
  readonly waived?: boolean;
}

/**
 * Derives the effective installment state from amounts and dates.
 *
 * Precedence (documented, deterministic): waived > paid > overdue >
 * partially_paid > due > upcoming. Lateness dominates partial payment so an
 * overdue installment is never hidden behind "partially paid".
 */
export function deriveInstallmentStatus(context: InstallmentStateContext): Result<InstallmentStatus> {
  const { amount, paidAmount, dueDate, asOfDate, waived } = context;
  if (!isValidIsoDate(dueDate) || !isValidIsoDate(asOfDate)) {
    return fail("invalid_terms", "dueDate and asOfDate must be valid ISO dates", { dueDate, asOfDate });
  }
  if (amount.currencyCode !== paidAmount.currencyCode) {
    return fail("currency_mismatch", "Installment amount and paid amount must share a currency");
  }
  if (!amount.isPositive()) {
    return fail("invalid_terms", "Installment amount must be positive", { amount: amount.toString() });
  }
  if (paidAmount.isNegative() || paidAmount.greaterThan(amount)) {
    return fail("invalid_terms", "Paid amount must be between zero and the installment amount", {
      paidAmount: paidAmount.toString(),
    });
  }
  if (waived === true) return ok("waived");
  if (paidAmount.equals(amount)) return ok("paid");
  if (asOfDate > dueDate) return ok("overdue");
  if (paidAmount.isPositive()) return ok("partially_paid");
  if (asOfDate === dueDate) return ok("due");
  return ok("upcoming");
}

export type InstallmentEvent =
  | "mark_due"
  | "mark_overdue"
  | "record_payment"
  | "waive"
  | "reverse_payment"
  | "recompute";

/**
 * Applies one installment event.
 *
 * `record_payment` derives the state from `paidAmount` (it never marks an
 * underpaid installment as paid). `reverse_payment` always yields `corrected`;
 * call `recompute` afterwards with the post-reversal paid amount.
 */
export function transitionInstallment(
  current: InstallmentStatus,
  event: InstallmentEvent,
  context: InstallmentStateContext,
): Result<InstallmentStatus> {
  switch (event) {
    case "mark_due":
      if (current === "upcoming") return ok("due");
      return fail("invalid_transition", `Cannot mark "${current}" installment as due`, { from: current, event });
    case "mark_overdue":
      if (current === "overdue") return ok("overdue");
      if (current === "upcoming" || current === "due" || current === "partially_paid") return ok("overdue");
      return fail("invalid_transition", `Cannot mark "${current}" installment as overdue`, { from: current, event });
    case "record_payment": {
      if (current === "waived" || current === "corrected") {
        return fail("invalid_transition", `Cannot record a payment on a "${current}" installment`, { from: current, event });
      }
      return deriveInstallmentStatus(context);
    }
    case "waive":
      if (current === "paid") {
        return fail("invalid_transition", "Cannot waive a paid installment; reverse the payment first", { from: current });
      }
      return ok("waived");
    case "reverse_payment":
      if (current === "paid" || current === "partially_paid") return ok("corrected");
      if (current === "overdue" && context.paidAmount.isPositive()) return ok("corrected");
      return fail("invalid_transition", `No payment to reverse on a "${current}" installment`, { from: current, event });
    case "recompute":
      return deriveInstallmentStatus(context);
  }
}

/** Amount still owed on an installment (never negative). */
export function installmentOutstanding(amount: Money, paidAmount: Money): Money {
  return amount.subtract(paidAmount).isNegative() ? Money.zero(amount.currencyCode) : amount.subtract(paidAmount);
}
