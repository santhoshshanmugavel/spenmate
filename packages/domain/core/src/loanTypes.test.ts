import { describe, expect, it } from "vitest";
import { Money } from "./Money.js";
import {
  basisPointsFromPercent,
  isKnown,
  isValidIsoDate,
  isUnknown,
  known,
  mapLegacyLoanCategory,
  mapLegacyRepaymentFrequency,
  unknown,
  validateInstallment,
  validateInterestRate,
  validateLoan,
  validateLoanTerms,
  type Loan,
  type LoanInstallment,
  type LoanTerms,
} from "./loanTypes.js";

const INR = "INR";
const m = (minor: number) => Money.fromMinorUnits(BigInt(minor), INR);
const usd = (minor: number) => Money.fromMinorUnits(BigInt(minor), "USD");

const baseTerms: LoanTerms = {
  currency: INR,
  sanctionedAmount: known(m(50_000_00)),
  disbursedPrincipal: m(45_000_00),
  outstandingPrincipal: known(m(30_000_00)),
  frequency: "monthly",
};

describe("known / unknown", () => {
  it("represents an unknown value explicitly and never coerces it to zero", () => {
    const value = unknown<Money>("interest_rate_unavailable");
    expect(isUnknown(value)).toBe(true);
    expect(isKnown(value)).toBe(false);
  });

  it("carries a known value", () => {
    const value = known(m(100));
    expect(isKnown(value)).toBe(true);
    if (isKnown(value)) expect(value.value.equals(m(100))).toBe(true);
  });
});

describe("validateInterestRate", () => {
  it.each([0, 945, 10_000])("accepts %i basis points", (bps: number) => {
    const result = validateInterestRate(bps);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.basisPoints).toBe(bps);
  });

  it.each([-1, 10_001, 9.5, Number.NaN])("rejects %s", (bps: number) => {
    const result = validateInterestRate(bps);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("invalid_rate");
  });
});

describe("validateLoanTerms", () => {
  it("accepts consistent terms", () => {
    expect(validateLoanTerms(baseTerms).ok).toBe(true);
  });

  it("accepts an unknown interest rate without inventing a value", () => {
    const terms = { ...baseTerms, interestRate: unknown<never>("interest_rate_unavailable") };
    expect(validateLoanTerms(terms).ok).toBe(true);
  });

  it("accepts an unknown sanctioned amount and outstanding principal", () => {
    const terms: LoanTerms = {
      ...baseTerms,
      sanctionedAmount: unknown("insufficient_terms"),
      outstandingPrincipal: unknown("outstanding_unverified"),
    };
    expect(validateLoanTerms(terms).ok).toBe(true);
  });

  it("rejects mixed currencies", () => {
    const result = validateLoanTerms({ ...baseTerms, outstandingPrincipal: known(usd(1)) });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("currency_mismatch");
  });

  it("rejects negative amounts", () => {
    const result = validateLoanTerms({ ...baseTerms, outstandingPrincipal: known(m(-1)) });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("negative_amount");
  });

  it("rejects an invalid rate carried in terms", () => {
    const result = validateLoanTerms({
      ...baseTerms,
      interestRate: known({ basisPoints: 20_000, rateType: "fixed" }),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("invalid_rate");
  });
});

describe("validateInstallment", () => {
  const base: LoanInstallment = {
    id: "i1",
    loanId: "l1",
    ownerId: "u1",
    sequence: 1,
    dueDate: "2026-01-10",
    amount: m(10_000),
    paidAmount: m(0),
    status: "upcoming",
  };

  it("accepts a consistent installment", () => {
    expect(validateInstallment(base).ok).toBe(true);
  });

  it("rejects a paid amount above the installment", () => {
    const result = validateInstallment({ ...base, paidAmount: m(10_001) });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("invalid_terms");
  });

  it("rejects mixed currencies", () => {
    const result = validateInstallment({ ...base, paidAmount: usd(1) });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("currency_mismatch");
  });
});

describe("basisPointsFromPercent", () => {
  it.each([
    ["9.45", 945],
    ["9.455", 946],
    ["0", 0],
    ["100", 10_000],
    ["8.5", 850],
  ])("converts %s%% to %i bps", (percent, expected) => {
    const result = basisPointsFromPercent(percent);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toBe(expected);
  });

  it.each(["-5", "100.01", "abc", "9.4.5"])("rejects %s", (percent) => {
    const result = basisPointsFromPercent(percent);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("invalid_rate");
  });
});

describe("isValidIsoDate", () => {
  it("accepts real calendar dates including leap days", () => {
    expect(isValidIsoDate("2024-02-29")).toBe(true);
    expect(isValidIsoDate("2026-12-16")).toBe(true);
  });

  it.each(["2026-02-30", "2025-02-29", "2026-13-01", "16-12-2026", "2026-1-1"])("rejects %s", (value) => {
    expect(isValidIsoDate(value)).toBe(false);
  });
});

describe("legacy mapping", () => {
  it("maps legacy categories", () => {
    expect(mapLegacyLoanCategory("car")).toBe("vehicle");
    expect(mapLegacyLoanCategory("home")).toBe("home");
    expect(mapLegacyLoanCategory("personal")).toBe("personal");
  });

  it("maps supported frequencies and keeps irregular unknown", () => {
    const monthly = mapLegacyRepaymentFrequency("monthly");
    expect(monthly.kind).toBe("known");
    if (monthly.kind === "known") expect(monthly.value).toBe("monthly");

    const irregular = mapLegacyRepaymentFrequency("irregular");
    expect(irregular.kind).toBe("unknown");
    if (irregular.kind === "unknown") expect(irregular.reason).toBe("repayment_frequency_unknown");
  });
});

describe("validateLoan", () => {
  const baseLoan: Loan = {
    id: "l1",
    ownerId: "u1",
    displayName: "Home loan",
    category: "home",
    terms: baseTerms,
    lifecycle: "active",
    provenance: {},
  };

  it("accepts a valid loan", () => {
    expect(validateLoan(baseLoan).ok).toBe(true);
  });

  it("rejects fee currency that differs from the loan currency", () => {
    const result = validateLoan({ ...baseLoan, fees: known(usd(100)) });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("currency_mismatch");
  });

  it("rejects negative penalties", () => {
    const result = validateLoan({ ...baseLoan, penalties: known(m(-1)) });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("negative_amount");
  });
});
