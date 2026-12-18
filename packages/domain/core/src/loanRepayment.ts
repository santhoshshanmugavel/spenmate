/**
 * Loan repayment and allocation contracts.
 *
 * A repayment records money the customer already paid outside Spenmate. The
 * domain never executes payments.
 *
 * Non-negotiable accounting rules encoded here:
 *   - Principal reduces the loan liability; it is not an expense.
 *   - Interest, fees and penalties are expense components.
 *   - An unknown split stays unknown. The unresolved remainder is never
 *     attributed to principal, so an unallocated repayment can never reduce
 *     outstanding principal by its full amount.
 */

import { Money, type CurrencyCode } from "./Money.js";
import {
  fail,
  known,
  ok,
  unknown,
  type FieldValue,
  type Result,
  type UnknownReason,
} from "./loanTypes.js";

// ── Types ──────────────────────────────────────────────────────────────────

/** Components a repayment can be allocated to. */
export type AllocationComponent = "principal" | "interest" | "fees" | "penalties";

/** What the recorded payment represents. */
export type RepaymentKind =
  | "installment"
  | "partial"
  | "extra_principal"
  | "lump_sum"
  | "early_closure"
  | "imported_match"
  | "correction"
  | "reversal";

export interface AllocationLine {
  readonly component: AllocationComponent;
  readonly amount: Money;
}

/**
 * The split of one repayment. `unresolved` is a known exact remainder when the
 * split is complete, or an explicit unknown with a reason when it is not.
 */
export interface RepaymentAllocation {
  readonly currency: CurrencyCode;
  readonly lines: readonly AllocationLine[];
  readonly unresolved: FieldValue<Money>;
}

export interface LoanRepayment {
  readonly id: string;
  readonly loanId: string;
  /** Owner id, duplicated on the child row so RLS never needs a join. */
  readonly ownerId: string;
  readonly amount: Money;
  /** ISO date YYYY-MM-DD the payment was made. */
  readonly paidOn: string;
  readonly kind: RepaymentKind;
  readonly installmentId?: string;
  /** Canonical bank/expense transaction this repayment represents or matches. */
  readonly linkedTransactionId?: string;
  readonly allocation: RepaymentAllocation;
  /** For corrections/reversals: the repayment being corrected. */
  readonly corrects?: string;
  /** Set on the original when it has been reversed. */
  readonly reversedBy?: string;
}

// ── Allocation ─────────────────────────────────────────────────────────────

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Builds a validated allocation.
 *
 * - Every line must share the repayment currency and be non-negative.
 * - Allocations may not exceed the repayment amount.
 * - If they are less than the amount, an `unresolvedReason` is required: the
 *   remainder is explicitly unknown rather than assumed to be principal.
 */
export function allocateRepayment(input: {
  readonly amount: Money;
  readonly lines: readonly AllocationLine[];
  readonly unresolvedReason?: UnknownReason;
}): Result<RepaymentAllocation> {
  const { amount, lines, unresolvedReason } = input;
  if (!amount.isPositive()) {
    return fail("negative_amount", "Repayment amount must be positive", { amount: amount.toString() });
  }
  const seen = new Set<AllocationComponent>();
  for (const line of lines) {
    if (line.amount.currencyCode !== amount.currencyCode) {
      return fail("currency_mismatch", "Allocation line currency must match the repayment currency");
    }
    if (line.amount.isNegative()) {
      return fail("negative_amount", "Allocation lines cannot be negative", { component: line.component });
    }
    if (seen.has(line.component)) {
      return fail("invalid_allocation", `Duplicate allocation component "${line.component}"`);
    }
    seen.add(line.component);
  }
  const knownTotal = Money.sum(amount.currencyCode, lines.map((l) => l.amount));
  if (knownTotal.greaterThan(amount)) {
    return fail("invalid_allocation", "Known allocations exceed the repayment amount", {
      amount: amount.toString(),
      knownTotal: knownTotal.toString(),
    });
  }
  const remainder = amount.subtract(knownTotal);
  if (!remainder.isZero() && unresolvedReason === undefined) {
    return fail("invalid_allocation", "Unresolved remainder requires an explicit reason", {
      remainder: remainder.toString(),
    });
  }
  return validateAllocation(amount, {
    currency: amount.currencyCode,
    lines,
    unresolved: remainder.isZero() ? known(Money.zero(amount.currencyCode)) : unknown(unresolvedReason as UnknownReason),
  });
}

/** Sum of the explicitly known allocation lines. */
export function allocationKnownTotal(allocation: RepaymentAllocation): Money {
  return Money.sum(allocation.currency, allocation.lines.map((l) => l.amount));
}

/**
 * Remainder not covered by known lines. Unknown when the split itself is
 * unknown -- callers must not mistake it for a resolved amount.
 */
export function allocationRemainder(amount: Money, allocation: RepaymentAllocation): FieldValue<Money> {
  const remainder = amount.subtract(allocationKnownTotal(allocation));
  return allocation.unresolved.kind === "unknown" ? unknown(allocation.unresolved.reason) : known(remainder);
}

/**
 * Principal explicitly allocated. Never includes the unresolved remainder --
 * this is the amount by which outstanding principal may legally decrease.
 */
export function principalAllocated(allocation: RepaymentAllocation): Money {
  const principal = allocation.lines.find((l) => l.component === "principal");
  return principal?.amount ?? Money.zero(allocation.currency);
}

/** Expense components (interest + fees + penalties). */
export function expenseAllocated(allocation: RepaymentAllocation): Money {
  return Money.sum(
    allocation.currency,
    allocation.lines.filter((l) => l.component !== "principal").map((l) => l.amount),
  );
}

/**
 * True when known lines plus a known unresolved value exactly equal the
 * repayment amount. Unknown remainders are not "balanced" -- they are
 * explicitly accepted as unknown.
 */
export function isAllocationFullyAccounted(amount: Money, allocation: RepaymentAllocation): boolean {
  if (allocation.unresolved.kind === "unknown") return false;
  return allocationKnownTotal(allocation).add(allocation.unresolved.value).equals(amount);
}

/**
 * Re-validates a hand-built allocation. Used on every repayment boundary so a
 * manually constructed object cannot smuggle mixed currencies, duplicate
 * components, or an inconsistent unresolved remainder past the domain.
 */
export function validateAllocation(amount: Money, allocation: RepaymentAllocation): Result<RepaymentAllocation> {
  if (allocation.currency !== amount.currencyCode) {
    return fail("currency_mismatch", "Allocation currency must match the repayment currency", {
      allocationCurrency: allocation.currency,
      amountCurrency: amount.currencyCode,
    });
  }
  const seen = new Set<AllocationComponent>();
  for (const line of allocation.lines) {
    if (line.amount.currencyCode !== allocation.currency) {
      return fail("currency_mismatch", "Allocation line currency must match the allocation currency", {
        component: line.component,
      });
    }
    if (line.amount.isNegative()) {
      return fail("negative_amount", "Allocation lines cannot be negative", { component: line.component });
    }
    if (seen.has(line.component)) {
      return fail("invalid_allocation", `Duplicate allocation component "${line.component}"`);
    }
    seen.add(line.component);
  }
  const knownTotal = allocationKnownTotal(allocation);
  if (knownTotal.greaterThan(amount)) {
    return fail("invalid_allocation", "Known allocations exceed the repayment amount", {
      amount: amount.toString(),
      knownTotal: knownTotal.toString(),
    });
  }
  if (allocation.unresolved.kind === "known") {
    if (!knownTotal.add(allocation.unresolved.value).equals(amount)) {
      return fail("invalid_allocation", "Known allocations plus unresolved must equal the repayment amount");
    }
  } else if (knownTotal.equals(amount)) {
    return fail("invalid_allocation", "Unresolved remainder is marked unknown but nothing is unresolved");
  }
  return ok(allocation);
}

// ── Repayment validation and identity ──────────────────────────────────────

/** Validates a repayment record at the domain boundary. */
export function validateRepayment(repayment: LoanRepayment): Result<LoanRepayment> {
  if (!repayment.amount.isPositive()) {
    return fail("negative_amount", "Repayment amount must be positive");
  }
  if (repayment.ownerId.length === 0) {
    return fail("invalid_terms", "Repayment must carry its owner id");
  }
  if (!ISO_DATE.test(repayment.paidOn)) {
    return fail("invalid_terms", "paidOn must be an ISO date (YYYY-MM-DD)", { paidOn: repayment.paidOn });
  }
  const allocation = validateAllocation(repayment.amount, repayment.allocation);
  if (!allocation.ok) return fail(allocation.error.code, allocation.error.message, allocation.error.details);
  if (repayment.kind === "reversal" && repayment.corrects === undefined) {
    return fail("invalid_allocation", "A reversal must reference the repayment it corrects");
  }
  return ok(repayment);
}

/**
 * Stable identity used to prevent duplicate financial events for the same
 * external payment. Includes the currency so equal minor units in different
 * currencies never collide, and the installment/kind/external reference when
 * available so two legitimate same-day payments remain distinct.
 */
export function repaymentFingerprint(input: {
  readonly loanId: string;
  readonly amount: Money;
  readonly paidOn: string;
  readonly linkedTransactionId?: string;
  readonly installmentId?: string;
  readonly kind?: RepaymentKind;
  readonly externalRef?: string;
}): string {
  return [
    input.loanId,
    input.amount.currencyCode,
    input.amount.amountMinorUnits.toString(),
    input.paidOn,
    input.installmentId ?? "none",
    input.kind ?? "none",
    input.linkedTransactionId ?? "none",
    input.externalRef ?? "none",
  ].join("|");
}

/** True when a repayment has not already been reversed. */
export function canReverse(repayment: LoanRepayment): boolean {
  return repayment.reversedBy === undefined && repayment.kind !== "reversal";
}

/**
 * Links a reversal to its original. Both records are returned updated; the
 * original keeps its history and is marked reversed, never deleted.
 */
export function linkReversal(
  original: LoanRepayment,
  reversal: LoanRepayment,
): Result<{ original: LoanRepayment; reversal: LoanRepayment }> {
  if (!canReverse(original)) {
    return fail("invalid_transition", "Repayment is already reversed or is itself a reversal", { id: original.id });
  }
  if (reversal.kind !== "reversal" || reversal.corrects !== original.id) {
    return fail("invalid_allocation", "Reversal must be a reversal record referencing the original");
  }
  if (reversal.loanId !== original.loanId || !reversal.amount.equals(original.amount)) {
    return fail("invalid_allocation", "Reversal must match the original loan and amount");
  }
  return ok({ original: { ...original, reversedBy: reversal.id }, reversal });
}
