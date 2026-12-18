/**
 * Deterministic loan amortisation (fixed-rate, payment-driven).
 *
 * Pure integer arithmetic through {@link Money}: per-period interest is
 * `opening * rateBps / (10000 * periodsPerYear)` with Money's documented
 * bank-rounding, and the final installment is computed as
 * `opening + interest` so the closing balance is exactly zero. That makes the
 * rounding residual land on the last payment instead of leaking into the
 * balance.
 *
 * Variable-rate schedules are explicitly unsupported: rates must be supplied
 * per period by a future schedule model, not silently approximated here.
 */

import { Money } from "./Money.js";
import {
  LOAN_PERIODS_PER_YEAR,
  fail,
  isValidIsoDate,
  ok,
  type LoanRepaymentFrequency,
  type Result,
} from "./loanTypes.js";

export interface AmortizationInput {
  readonly principal: Money;
  /** Annual nominal rate in basis points (0 = interest-free). */
  readonly annualRateBps: number;
  /** Contractual installment amount in minor units. */
  readonly installment: Money;
  readonly frequency: LoanRepaymentFrequency;
  /** Safety cap; defaults to 1200 installments (100 years monthly). */
  readonly maxInstallments?: number;
}

export interface AmortizationInstallment {
  readonly sequence: number;
  readonly openingBalance: Money;
  readonly interest: Money;
  readonly principal: Money;
  readonly payment: Money;
  readonly closingBalance: Money;
}

export interface AmortizationResult {
  readonly installments: readonly AmortizationInstallment[];
  readonly totalInterest: Money;
  readonly totalPaid: Money;
  readonly periods: number;
  readonly assumptions: readonly string[];
}

const DEFAULT_MAX_INSTALLMENTS = 1200;

/**
 * Amortises a loan until the balance reaches exactly zero.
 *
 * Fails with:
 *   - `negative_amount` for a negative principal or a non-positive installment
 *     on a positive principal;
 *   - `invalid_rate` when the rate is not an integer in [0, 10000];
 *   - `payment_below_interest` when an installment cannot cover accrued
 *     interest (the loan would never amortise);
 *   - `term_exceeds_cap` when the schedule would exceed `maxInstallments`.
 */
export function amortizeLoan(input: AmortizationInput): Result<AmortizationResult> {
  const { principal, annualRateBps, installment, frequency } = input;
  const maxInstallments = input.maxInstallments ?? DEFAULT_MAX_INSTALLMENTS;
  const currency = principal.currencyCode;

  if (installment.currencyCode !== currency) {
    return fail("currency_mismatch", "Installment currency must match the principal currency");
  }
  if (principal.isNegative()) {
    return fail("negative_amount", "Principal cannot be negative", { principal: principal.toString() });
  }
  if (!Number.isInteger(annualRateBps) || annualRateBps < 0 || annualRateBps > 10_000) {
    return fail("invalid_rate", "Annual rate must be integer basis points in [0, 10000]", { annualRateBps });
  }
  if (principal.isZero()) {
    return ok({
      installments: [],
      totalInterest: Money.zero(currency),
      totalPaid: Money.zero(currency),
      periods: 0,
      assumptions: ["Principal is zero, so there is nothing to amortise."],
    });
  }
  if (!installment.isPositive()) {
    return fail("negative_amount", "Installment must be positive for a positive principal", {
      installment: installment.toString(),
    });
  }
  if (!Number.isInteger(maxInstallments) || maxInstallments <= 0) {
    return fail("invalid_terms", "maxInstallments must be a positive integer");
  }

  const periodsPerYear = BigInt(LOAN_PERIODS_PER_YEAR[frequency]);
  const rate = BigInt(annualRateBps);
  const interestDenominator = 10_000n * periodsPerYear;

  const installments: AmortizationInstallment[] = [];
  let balance = principal;
  let totalInterest = Money.zero(currency);
  let totalPaid = Money.zero(currency);

  for (let sequence = 1; balance.isPositive(); sequence++) {
    if (sequence > maxInstallments) {
      return fail("term_exceeds_cap", "Amortisation exceeded the installment cap", {
        maxInstallments,
        balance: balance.toString(),
      });
    }
    const interest = balance.multiplyRational(rate, interestDenominator);
    const owed = balance.add(interest);
    const payment = Money.min(installment, owed);
    const principalPortion = payment.subtract(interest);

    if (principalPortion.isNegative() || principalPortion.isZero()) {
      return fail(
        "payment_below_interest",
        "Installment does not cover accrued interest; the loan would never amortise",
        { interest: interest.toString(), installment: installment.toString() },
      );
    }

    const closing = balance.subtract(principalPortion);
    installments.push({
      sequence,
      openingBalance: balance,
      interest,
      principal: principalPortion,
      payment,
      closingBalance: closing,
    });
    balance = closing;
    totalInterest = totalInterest.add(interest);
    totalPaid = totalPaid.add(payment);
  }

  return ok({ installments, totalInterest, totalPaid, periods: installments.length, assumptions: AMORTIZATION_ASSUMPTIONS });
}

const AMORTIZATION_ASSUMPTIONS = [
  "Fixed nominal annual rate applied per period as rate / periodsPerYear.",
  "Interest uses Money.multiplyRational (banker's rounding); the final installment absorbs the rounding residual.",
  "Payments occur at period end; fees, penalties and variable rates are not modeled.",
  "A variable-rate loan requires a per-period rate schedule and is intentionally unsupported here.",
] as const;

// ── Schedule dates ─────────────────────────────────────────────────────────

const MONTHS_PER_FREQUENCY: Readonly<Partial<Record<LoanRepaymentFrequency, number>>> = {
  monthly: 1,
  every_2_months: 2,
  quarterly: 3,
  every_6_months: 6,
  yearly: 12,
};

function daysInMonth(year: number, month1: number): number {
  return new Date(Date.UTC(year, month1, 0)).getUTCDate();
}

function addDaysClamped(dateIso: string, days: number): string {
  const [y, m, d] = dateIso.split("-").map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

function addMonthsClamped(dateIso: string, months: number): string {
  const [y, m, d] = dateIso.split("-").map(Number) as [number, number, number];
  const total = y * 12 + (m - 1) + months;
  const ty = Math.floor(total / 12);
  const tm = (total % 12) + 1;
  const td = Math.min(d, daysInMonth(ty, tm));
  return `${ty}-${String(tm).padStart(2, "0")}-${String(td).padStart(2, "0")}`;
}

/**
 * Advances an ISO date by `periods` repayment periods with month-end clamping
 * (Jan 31 + 1 month = Feb 28/29, never cascading into March).
 */
export function addLoanPeriods(
  dateIso: string,
  frequency: LoanRepaymentFrequency,
  periods = 1,
): Result<string> {
  if (!isValidIsoDate(dateIso)) {
    return fail("invalid_terms", "Date must be a valid ISO YYYY-MM-DD date", { dateIso });
  }
  if (!Number.isInteger(periods) || periods < 0) {
    return fail("invalid_terms", "periods must be a non-negative integer", { periods });
  }
  if (frequency === "weekly") return ok(addDaysClamped(dateIso, 7 * periods));
  if (frequency === "biweekly") return ok(addDaysClamped(dateIso, 14 * periods));
  const months = MONTHS_PER_FREQUENCY[frequency];
  if (months === undefined) {
    return fail("unsupported_interest_model", `Unsupported frequency "${frequency}"`);
  }
  return ok(addMonthsClamped(dateIso, months * periods));
}

/** Due date of the installment at `periods` offset (0 = start date). */
export function installmentDueDate(
  startDate: string,
  frequency: LoanRepaymentFrequency,
  periods: number,
): Result<string> {
  return addLoanPeriods(startDate, frequency, periods);
}
