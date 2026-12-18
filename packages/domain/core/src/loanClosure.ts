/**
 * Early-closure (foreclosure) estimate.
 *
 * This is a deterministic estimate, never a lender quotation. Missing penalty
 * or fee information stays unknown -- it is never treated as zero -- while a
 * clearly labelled lower bound (principal + accrued interest) is still
 * returned. The lender's statement remains authoritative.
 */

import { Money } from "./Money.js";
import {
  fail,
  isValidIsoDate,
  known,
  ok,
  unknown,
  type FieldValue,
  type Result,
  type UnknownReason,
} from "./loanTypes.js";

export interface EarlyClosureInput {
  readonly outstandingPrincipal: Money;
  readonly annualRateBps: number;
  /** Whole days since the last interest-bearing payment. */
  readonly daysSinceLastPayment: number;
  /** When supplied (e.g. from a statement), used instead of the estimate. */
  readonly accruedInterest?: FieldValue<Money>;
  readonly penalty?: FieldValue<Money>;
  readonly foreclosureFee?: FieldValue<Money>;
  /** ISO date of the estimate. */
  readonly asOfDate: string;
}

export interface EarlyClosureEstimate {
  readonly principal: Money;
  readonly accruedInterest: FieldValue<Money>;
  readonly penalty: FieldValue<Money>;
  readonly foreclosureFee: FieldValue<Money>;
  /** Principal + accrued + penalty + fee, or unknown with the missing reason. */
  readonly totalPayoff: FieldValue<Money>;
  /** Lower bound that is known for certain: principal + accrued interest. */
  readonly minimumPayoff: Money;
  /** The date this estimate was made for (echoed from the input). */
  readonly asOfDate: string;
  /** Always false: this is an estimate, not a lender quote. */
  readonly isLenderQuote: false;
  readonly assumptions: readonly string[];
}

/**
 * Estimates the payoff amount for closing a loan early.
 *
 * Accrued interest (when not supplied) is
 * `principal * rateBps * days / (10000 * 365)`, evaluated exactly in minor
 * units. Penalty and fee are reported as unknown unless supplied.
 */
export function estimateEarlyClosure(input: EarlyClosureInput): Result<EarlyClosureEstimate> {
  const { outstandingPrincipal, annualRateBps, daysSinceLastPayment, asOfDate } = input;
  if (outstandingPrincipal.isNegative()) {
    return fail("negative_amount", "Outstanding principal cannot be negative");
  }
  if (!Number.isInteger(annualRateBps) || annualRateBps < 0 || annualRateBps > 10_000) {
    return fail("invalid_rate", "Annual rate must be integer basis points in [0, 10000]", { annualRateBps });
  }
  if (!Number.isInteger(daysSinceLastPayment) || daysSinceLastPayment < 0) {
    return fail("invalid_terms", "daysSinceLastPayment must be a non-negative integer");
  }
  if (!isValidIsoDate(asOfDate)) {
    return fail("invalid_terms", "asOfDate must be a valid ISO date", { asOfDate });
  }
  const currency = outstandingPrincipal.currencyCode;
  for (const value of [input.accruedInterest, input.penalty, input.foreclosureFee]) {
    if (value?.kind === "known" && value.value.currencyCode !== currency) {
      return fail("currency_mismatch", "All closure components must share the principal currency");
    }
    if (value?.kind === "known" && value.value.isNegative()) {
      return fail("negative_amount", "Closure components cannot be negative");
    }
  }

  const accruedInterest: FieldValue<Money> =
    input.accruedInterest ??
    known(
      outstandingPrincipal.multiplyRational(
        BigInt(annualRateBps) * BigInt(daysSinceLastPayment),
        10_000n * 365n,
      ),
    );

  const penalty: FieldValue<Money> = input.penalty ?? unknown("lender_penalty_unknown");
  const foreclosureFee: FieldValue<Money> = input.foreclosureFee ?? unknown("lender_fee_unknown");

  const minimumPayoff = accruedInterest.kind === "known"
    ? outstandingPrincipal.add(accruedInterest.value)
    : outstandingPrincipal;

  let totalPayoff: FieldValue<Money>;
  if (accruedInterest.kind === "known" && penalty.kind === "known" && foreclosureFee.kind === "known") {
    totalPayoff = known(
      outstandingPrincipal.add(accruedInterest.value).add(penalty.value).add(foreclosureFee.value),
    );
  } else {
    const reason: UnknownReason =
      accruedInterest.kind === "unknown"
        ? accruedInterest.reason
        : penalty.kind === "unknown"
          ? penalty.reason
          : (foreclosureFee as { reason: UnknownReason }).reason;
    totalPayoff = unknown(reason);
  }

  return ok({
    principal: outstandingPrincipal,
    accruedInterest,
    penalty,
    foreclosureFee,
    totalPayoff,
    minimumPayoff,
    asOfDate,
    isLenderQuote: false,
    assumptions: [
      "Accrued interest is estimated at the nominal annual rate over the given days using a 365-day year.",
      "Penalty and foreclosure fee are unknown unless supplied; they are never assumed to be zero.",
      "The lender's own statement is authoritative and may differ.",
    ],
  });
}
