/**
 * Repayment capacity -- how much extra a customer can put toward debt after
 * protecting essential spending and existing obligations.
 *
 * Architecture decision (Phase 0B cross-review): Safe-to-Spend is a residual,
 * already net of goal/card/bill/commitment/Smart-Save reserves, and may be
 * capped or negative. It is therefore NOT an input here. Capacity composes the
 * underlying items exactly once. Safe-to-Spend may be used by callers as a
 * displayed ceiling or by tests as an oracle -- never as a second input from
 * which its own reserves are subtracted again.
 *
 * Invariants (tested):
 *   - adding an obligation or reserve can never increase capacity;
 *   - available credit can never increase capacity;
 *   - a negative surplus can never produce positive capacity;
 *   - missing income/expenses produce an explicit unknown, never zero.
 */

import { Money } from "./Money.js";
import {
  fail,
  isKnown,
  known,
  ok,
  unknown,
  type FieldValue,
  type Result,
  type UnknownReason,
} from "./loanTypes.js";

export interface RepaymentCapacityInput {
  readonly currency: string;
  readonly monthlyIncome: FieldValue<Money>;
  readonly essentialExpenses: FieldValue<Money>;
  readonly debtMinimums: FieldValue<Money>;
  /**
   * Each existing obligation exactly once. Callers must not pass two views of
   * the same obligation (for example a loan minimum AND its commitment
   * reserve): the domain cannot detect semantic duplicates.
   */
  readonly existingObligations: readonly FieldValue<Money>[];
  readonly emergencyLiquidity: Money;
  readonly emergencyTargetMonths: number;
  /** Informational only -- accepted so tests can prove capacity ignores it. */
  readonly availableCredit: Money;
  readonly proposedExtraRepayment?: Money;
}

export type CapacityBindingConstraint = "obligations" | "liquidity" | "none" | "unknown";

export interface RepaymentCapacityResult {
  readonly capacity: FieldValue<Money>;
  /** Income minus essential expenses and every obligation (may be negative). */
  readonly surplus?: Money;
  readonly bindingConstraint: CapacityBindingConstraint;
  /** How far emergency liquidity is below its target (never subtracted from capacity). */
  readonly liquidityGap?: Money;
  readonly proposedAffordable?: boolean;
  readonly proposedShortfall?: Money;
  readonly assumptions: readonly string[];
}

const ASSUMPTIONS = [
  "Every existing obligation is supplied exactly once by the caller.",
  "Available credit is not owned money and never increases capacity.",
  "Emergency liquidity is a constraint signal, not a capacity component.",
  "Capacity is a monthly surplus estimate, not a guarantee of affordability.",
] as const;

function sameCurrency(currency: string, monies: readonly Money[]): boolean {
  return monies.every((m) => m.currencyCode === currency);
}

/**
 * Calculates extra repayment capacity.
 *
 * Returns `capacity: unknown(reason)` when a required input is unknown.
 * A negative or zero surplus yields zero capacity. The emergency-buffer
 * shortfall is reported as `liquidityGap` and never added or subtracted.
 */
export function calculateRepaymentCapacity(input: RepaymentCapacityInput): Result<RepaymentCapacityResult> {
  const { currency } = input;
  if (!/^[A-Z]{3}$/.test(currency)) {
    return fail("invalid_terms", "currency must be a 3-letter ISO 4217 code", { currency });
  }
  if (!Number.isInteger(input.emergencyTargetMonths) || input.emergencyTargetMonths < 0 || input.emergencyTargetMonths > 60) {
    return fail("invalid_terms", "emergencyTargetMonths must be an integer in [0, 60]", {
      emergencyTargetMonths: input.emergencyTargetMonths,
    });
  }

  const providedMonies: Money[] = [input.emergencyLiquidity, input.availableCredit];
  for (const field of [input.monthlyIncome, input.essentialExpenses, input.debtMinimums]) {
    if (isKnown(field)) providedMonies.push(field.value);
  }
  for (const obligation of input.existingObligations) {
    if (isKnown(obligation)) providedMonies.push(obligation.value);
  }
  if (input.proposedExtraRepayment !== undefined) providedMonies.push(input.proposedExtraRepayment);
  if (!sameCurrency(currency, providedMonies)) {
    return fail("currency_mismatch", "All capacity inputs must share one currency", { currency });
  }
  for (const m of providedMonies) {
    if (m.isNegative()) return fail("negative_amount", "Capacity inputs cannot be negative", { amount: m.toString() });
  }

  const unknownObligation = input.existingObligations.find((o) => o.kind === "unknown");
  const firstUnknown: UnknownReason | undefined =
    (input.monthlyIncome.kind === "unknown" ? input.monthlyIncome.reason : undefined) ??
    (input.essentialExpenses.kind === "unknown" ? input.essentialExpenses.reason : undefined) ??
    (input.debtMinimums.kind === "unknown" ? input.debtMinimums.reason : undefined) ??
    (unknownObligation?.kind === "unknown" ? unknownObligation.reason : undefined);

  const liquidityGap =
    input.essentialExpenses.kind === "known"
      ? Money.max(
          Money.zero(currency),
          input.essentialExpenses.value
            .multiplyRational(BigInt(input.emergencyTargetMonths), 1n)
            .subtract(input.emergencyLiquidity),
        )
      : undefined;

  if (firstUnknown !== undefined) {
    return ok({
      capacity: unknown(firstUnknown),
      bindingConstraint: "unknown",
      ...(liquidityGap !== undefined ? { liquidityGap } : {}),
      assumptions: ASSUMPTIONS,
    });
  }

  const income = (input.monthlyIncome as { value: Money }).value;
  const essential = (input.essentialExpenses as { value: Money }).value;
  const minimums = (input.debtMinimums as { value: Money }).value;
  const obligations = Money.sum(
    currency,
    input.existingObligations.map((o) => (o as { value: Money }).value),
  );

  const surplus = income.subtract(essential).subtract(minimums).subtract(obligations);
  const capacity = surplus.isPositive() ? surplus : Money.zero(currency);

  let bindingConstraint: CapacityBindingConstraint = "none";
  if (!surplus.isPositive()) bindingConstraint = "obligations";
  else if (liquidityGap !== undefined && liquidityGap.isPositive()) bindingConstraint = "liquidity";

  const proposed = input.proposedExtraRepayment;
  const proposedAffordable = proposed === undefined ? undefined : capacity.greaterThanOrEqual(proposed);
  const proposedShortfall =
    proposed === undefined || proposedAffordable === true
      ? undefined
      : proposed.subtract(capacity);

  return ok({
    capacity: known(capacity),
    surplus,
    bindingConstraint,
    ...(liquidityGap !== undefined ? { liquidityGap } : {}),
    ...(proposedAffordable !== undefined ? { proposedAffordable } : {}),
    ...(proposedShortfall !== undefined ? { proposedShortfall } : {}),
    assumptions: ASSUMPTIONS,
  });
}
