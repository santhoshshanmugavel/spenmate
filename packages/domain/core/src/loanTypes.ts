/**
 * Loans domain foundation -- shared types, value objects and result contracts.
 *
 * Pure domain code: zero I/O, zero Supabase, zero React, zero AI. Financial
 * amounts are always {@link Money} (integer minor units, ADR-0002); rates are
 * integer basis points; nothing here uses floating point.
 *
 * Two rules are structural rather than conventional:
 *   1. A missing financial value is represented as {@link UnknownValue} with a
 *      reason -- never as zero and never as a guessed number.
 *   2. Domain failures are returned as {@link Result} values carrying a stable
 *      {@link LoanErrorCode}, so application services never parse messages.
 */

import { Money, type CurrencyCode } from "./Money.js";

// ── Loan categories and rate model ───────────────────────────────────────────

/** Product-level loan categories. Deliberately broader than the legacy enum. */
export type LoanCategory =
  | "personal"
  | "business"
  | "vehicle"
  | "home"
  | "education"
  | "secured"
  | "unsecured"
  | "other";

/** Whether the contractual interest rate may change over the loan's life. */
export type RateType = "fixed" | "variable";

/**
 * Repayment frequencies supported by the Loans domain.
 *
 * This is the Loans-specific subset of the product's recurrence vocabulary;
 * the per-year factor below is what amortisation and interest accrual use.
 */
export type LoanRepaymentFrequency =
  | "weekly"
  | "biweekly"
  | "monthly"
  | "every_2_months"
  | "quarterly"
  | "every_6_months"
  | "yearly";

/** Number of installments per year for each supported frequency. */
export const LOAN_PERIODS_PER_YEAR: Readonly<Record<LoanRepaymentFrequency, number>> = {
  weekly: 52,
  biweekly: 26,
  monthly: 12,
  every_2_months: 6,
  quarterly: 4,
  every_6_months: 2,
  yearly: 1,
};

/**
 * Overall loan lifecycle. Separate from installment state: a loan can be
 * active while individual installments are overdue.
 */
export type LoanLifecycleStatus =
  | "draft"
  | "active"
  | "paused"
  | "repayment_complete_unconfirmed"
  | "closed"
  | "written_off"
  | "cancelled"
  | "archived";

/**
 * Per-installment state. `corrected` marks an installment whose payment was
 * reversed and whose effective state is being recomputed.
 */
export type InstallmentStatus =
  | "upcoming"
  | "due"
  | "overdue"
  | "partially_paid"
  | "paid"
  | "waived"
  | "corrected";

/** A nominal annual interest rate in integer basis points (1% = 100 bps). */
export interface InterestRate {
  readonly basisPoints: number;
  readonly rateType: RateType;
}

/** Maximum accepted annual rate: 100.00%. */
export const MAX_INTEREST_BPS = 10_000;

// ── Result and error contracts ───────────────────────────────────────────────

/** Stable, transport-independent error codes. Never HTTP status codes. */
export type LoanErrorCode =
  | "invalid_terms"
  | "invalid_rate"
  | "invalid_transition"
  | "invalid_allocation"
  | "invalid_order"
  | "currency_mismatch"
  | "negative_amount"
  | "insufficient_inputs"
  | "unsupported_interest_model"
  | "payment_below_interest"
  | "term_exceeds_cap"
  | "unknown_lender_fee"
  | "invalid_simulation"
  | "infeasible_plan"
  | "closure_evidence_required";

export interface LoanDomainError {
  readonly code: LoanErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

/** Explicit success/failure value -- no exceptions for expected failures. */
export type Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: LoanDomainError };

export function ok<T>(value: T): Result<T> {
  return { ok: true, value };
}

export function fail<T>(
  code: LoanErrorCode,
  message: string,
  details?: Readonly<Record<string, unknown>>,
): Result<T> {
  return details === undefined ? { ok: false, error: { code, message } } : { ok: false, error: { code, message, details } };
}

// ── Known / unknown values ──────────────────────────────────────────────────

/** Why a value is unknown. A reason is preserved so callers can explain it. */
export type UnknownReason =
  | "interest_rate_unavailable"
  | "outstanding_unverified"
  | "allocation_unknown"
  | "lender_fee_unknown"
  | "lender_penalty_unknown"
  | "closure_unconfirmed"
  | "maturity_date_unknown"
  | "income_unavailable"
  | "essential_expenses_unavailable"
  | "obligations_unavailable"
  | "rate_unavailable"
  | "repayment_frequency_unknown"
  | "insufficient_terms";

export interface UnknownValue {
  readonly kind: "unknown";
  readonly reason: UnknownReason;
}

export interface KnownValue<T> {
  readonly kind: "known";
  readonly value: T;
}

/**
 * A financial value that is either known or explicitly unknown.
 *
 * This is the only sanctioned way to represent missing financial data:
 * `unknown("interest_rate_unavailable")` never silently becomes `Money.zero`.
 */
export type FieldValue<T> = KnownValue<T> | UnknownValue;

export function known<T>(value: T): KnownValue<T> {
  return { kind: "known", value };
}

export function unknown<T = never>(reason: UnknownReason): FieldValue<T> {
  return { kind: "unknown", reason };
}

export function isKnown<T>(value: FieldValue<T>): value is KnownValue<T> {
  return value.kind === "known";
}

export function isUnknown<T>(value: FieldValue<T>): value is UnknownValue {
  return value.kind === "unknown";
}

// ── Provenance ──────────────────────────────────────────────────────────────

/**
 * Where a financial value came from. `legacy` is reserved for rows migrated
 * from the retired Loan Tracker; `unknown` means the source was never recorded.
 */
export type ProvenanceSource =
  | "user_entered"
  | "document_extracted"
  | "imported"
  | "calculated"
  | "estimated"
  | "legacy"
  | "unknown";

export type ProvenanceConfidence = "high" | "medium" | "low";

export interface Provenance {
  readonly source: ProvenanceSource;
  readonly confidence?: ProvenanceConfidence;
  /** ISO date the value was last confirmed against a source document. */
  readonly lastVerifiedDate?: string;
  readonly note?: string;
}

/** Loan fields whose provenance is materially important. */
export type LoanProvenanceField =
  | "sanctionedAmount"
  | "disbursedPrincipal"
  | "outstandingPrincipal"
  | "totalOutstanding"
  | "interestRate"
  | "installmentAmount"
  | "nextDueDate"
  | "maturityDate"
  | "fees"
  | "penalties";

export type ProvenanceMap = Readonly<Partial<Record<LoanProvenanceField, Provenance>>>;

// ── Closure evidence ────────────────────────────────────────────────────────

/**
 * Evidence that a lender considers a loan closed. A user-recorded final
 * repayment is NOT closure evidence -- only the lender-facing kinds below
 * authorize the `closed` lifecycle state.
 */
export type ClosureEvidenceKind =
  | "lender_confirmation"
  | "lender_statement"
  | "no_objection_certificate"
  | "user_attestation";

export interface LoanClosureEvidence {
  readonly kind: ClosureEvidenceKind;
  readonly reference?: string;
  /** ISO date the evidence was verified. */
  readonly verifiedAt: string;
}

/** User attestation alone never authorizes `closed`. */
export function isReliableClosureEvidence(evidence: LoanClosureEvidence): boolean {
  return evidence.kind !== "user_attestation" && isValidIsoDate(evidence.verifiedAt);
}

/** Strict ISO date check: format AND a real calendar date (rejects 2026-02-30). */
export function isValidIsoDate(dateIso: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) return false;
  const [year, month, day] = dateIso.split("-").map(Number) as [number, number, number];
  if (month < 1 || month > 12 || day < 1) return false;
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

// ── Loan terms and aggregate ────────────────────────────────────────────────

/**
 * Financial terms of a loan. Every value is either present or explicitly
 * unknown; optional fields are truly absent only when the product does not
 * require them.
 */
export interface LoanTerms {
  readonly currency: CurrencyCode;
  /** Lender-approved amount. Not the same as disbursed principal. */
  readonly sanctionedAmount: FieldValue<Money>;
  /** Amount actually borrowed. */
  readonly disbursedPrincipal: Money;
  /** Remaining liability in principal terms (never includes interest/fees). */
  readonly outstandingPrincipal: FieldValue<Money>;
  /** Principal + interest + fees + penalties, when the lender states it. */
  readonly totalOutstanding?: FieldValue<Money>;
  readonly interestRate?: FieldValue<InterestRate>;
  readonly installmentAmount?: FieldValue<Money>;
  readonly frequency: LoanRepaymentFrequency;
  /** ISO date (YYYY-MM-DD). */
  readonly startDate?: string;
  readonly maturityDate?: FieldValue<string>;
  readonly nextDueDate?: FieldValue<string>;
}

export interface Loan {
  readonly id: string;
  readonly ownerId: string;
  readonly displayName: string;
  readonly lender?: string;
  readonly category: LoanCategory;
  readonly terms: LoanTerms;
  readonly paymentAccountId?: string;
  readonly reserveAccountId?: string;
  readonly lifecycle: LoanLifecycleStatus;
  readonly provenance: ProvenanceMap;
  readonly closureEvidence?: LoanClosureEvidence;
  readonly fees?: FieldValue<Money>;
  readonly penalties?: FieldValue<Money>;
  readonly notes?: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

/** One scheduled installment of a loan. */
export interface LoanInstallment {
  readonly id: string;
  readonly loanId: string;
  /** Owner id, duplicated on the child row so RLS never needs a join. */
  readonly ownerId: string;
  /** 1-based position in the contractual schedule. */
  readonly sequence: number;
  readonly dueDate: string;
  readonly amount: Money;
  readonly paidAmount: Money;
  readonly status: InstallmentStatus;
  readonly principalDue?: FieldValue<Money>;
  readonly interestDue?: FieldValue<Money>;
  readonly feesDue?: FieldValue<Money>;
  readonly penaltiesDue?: FieldValue<Money>;
}

// ── Validators ──────────────────────────────────────────────────────────────

/** Validates a rate: integer basis points in [0, 10000]. */
export function validateInterestRate(basisPoints: number, rateType: RateType = "fixed"): Result<InterestRate> {
  if (!Number.isInteger(basisPoints) || basisPoints < 0 || basisPoints > MAX_INTEREST_BPS) {
    return fail("invalid_rate", `Interest rate must be an integer number of basis points in [0, ${MAX_INTEREST_BPS}]`, {
      basisPoints,
    });
  }
  return ok({ basisPoints, rateType });
}

function sameCurrency(currency: CurrencyCode, monies: readonly Money[]): boolean {
  return monies.every((m) => m.currencyCode === currency);
}

/**
 * Validates that all monetary terms share one currency and are non-negative.
 * Does not invent relationships between sanctioned/disbursed/outstanding.
 */
export function validateLoanTerms(terms: LoanTerms): Result<LoanTerms> {
  const monies: Money[] = [terms.disbursedPrincipal];
  if (terms.sanctionedAmount.kind === "known") monies.push(terms.sanctionedAmount.value);
  if (terms.outstandingPrincipal.kind === "known") monies.push(terms.outstandingPrincipal.value);
  if (terms.totalOutstanding?.kind === "known") monies.push(terms.totalOutstanding.value);
  if (terms.installmentAmount?.kind === "known") monies.push(terms.installmentAmount.value);

  if (!sameCurrency(terms.currency, monies)) {
    return fail("currency_mismatch", "All loan amounts must share the loan currency", { currency: terms.currency });
  }
  for (const m of monies) {
    if (m.isNegative()) {
      return fail("negative_amount", "Loan amounts cannot be negative", { amount: m.toString() });
    }
  }
  if (terms.interestRate?.kind === "known") {
    const rate = validateInterestRate(terms.interestRate.value.basisPoints, terms.interestRate.value.rateType);
    if (!rate.ok) return fail(rate.error.code, rate.error.message, rate.error.details);
  }
  return ok(terms);
}

/** Validates an installment's monetary consistency. */
export function validateInstallment(installment: LoanInstallment): Result<LoanInstallment> {
  const { amount, paidAmount } = installment;
  if (amount.currencyCode !== paidAmount.currencyCode) {
    return fail("currency_mismatch", "Installment amount and paid amount must share a currency");
  }
  if (amount.isNegative() || paidAmount.isNegative()) {
    return fail("negative_amount", "Installment amounts cannot be negative");
  }
  if (paidAmount.greaterThan(amount)) {
    return fail("invalid_terms", "Paid amount cannot exceed the installment amount", {
      amount: amount.toString(),
      paidAmount: paidAmount.toString(),
    });
  }
  return ok(installment);
}

/** Validates a loan aggregate: terms plus the currency of fees/penalties. */
export function validateLoan(loan: Loan): Result<Loan> {
  const terms = validateLoanTerms(loan.terms);
  if (!terms.ok) return fail(terms.error.code, terms.error.message, terms.error.details);

  const extra: Money[] = [];
  if (loan.fees?.kind === "known") extra.push(loan.fees.value);
  if (loan.penalties?.kind === "known") extra.push(loan.penalties.value);
  for (const money of extra) {
    if (money.currencyCode !== loan.terms.currency) {
      return fail("currency_mismatch", "Fees and penalties must share the loan currency");
    }
    if (money.isNegative()) return fail("negative_amount", "Fees and penalties cannot be negative");
  }
  return ok(loan);
}

// ── Percent → basis points (exact, no floating point) ──────────────────────

/**
 * Converts a percentage string (as stored in legacy `numeric(6,3)`) to integer
 * basis points, rounding half away from zero at the third decimal.
 *
 * Examples: "9.45" → 945, "9.455" → 946, "0" → 0, "100" → 10000.
 * Rejects negatives, malformed input, and values above 100%.
 */
export function basisPointsFromPercent(percent: string): Result<number> {
  const match = /^(\d{1,3})(?:\.(\d{1,3}))?$/.exec(percent.trim());
  if (match === null) {
    return fail("invalid_rate", "Percent must be a non-negative decimal string", { percent });
  }
  const whole = Number(match[1]);
  const fraction = (match[2] ?? "").padEnd(3, "0");
  let basisPoints = whole * 100 + Number(fraction.slice(0, 2));
  if (Number(fraction[2]) >= 5) basisPoints += 1;
  if (basisPoints > MAX_INTEREST_BPS) {
    return fail("invalid_rate", "Percent exceeds 100%", { percent, basisPoints });
  }
  return ok(basisPoints);
}

// ── Legacy mapping helpers (used by the Phase 2 migration) ────────────────

/** Maps the legacy `loan_type` enum to a Phase 1 category. */
export function mapLegacyLoanCategory(
  legacy: "home" | "car" | "personal" | "education" | "business" | "other",
): LoanCategory {
  if (legacy === "car") return "vehicle";
  return legacy;
}

/**
 * Maps a legacy `repayment_frequency` value. `irregular` (and anything
 * unrecognised) has no cadence equivalent and stays explicitly unknown.
 */
export function mapLegacyRepaymentFrequency(frequency: string): FieldValue<LoanRepaymentFrequency> {
  const supported: readonly LoanRepaymentFrequency[] = [
    "weekly",
    "biweekly",
    "monthly",
    "every_2_months",
    "quarterly",
    "every_6_months",
    "yearly",
  ];
  const match = supported.find((f) => f === frequency);
  return match === undefined ? unknown("repayment_frequency_unknown") : known(match);
}
