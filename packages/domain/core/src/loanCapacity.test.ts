import { describe, expect, it } from "vitest";
import { Money } from "./Money.js";
import { calculateRepaymentCapacity, type RepaymentCapacityInput } from "./loanCapacity.js";
import { known, unknown, type Result } from "./loanTypes.js";
import type { RepaymentCapacityResult } from "./loanCapacity.js";

const INR = "INR";
const m = (minor: number) => Money.fromMinorUnits(BigInt(minor), INR);
const usd = (minor: number) => Money.fromMinorUnits(BigInt(minor), "USD");

function input(overrides: Partial<RepaymentCapacityInput> = {}): RepaymentCapacityInput {
  return {
    currency: INR,
    monthlyIncome: known(m(100_000)),
    essentialExpenses: known(m(40_000)),
    debtMinimums: known(m(10_000)),
    existingObligations: [known(m(5_000))],
    emergencyLiquidity: m(100_000),
    emergencyTargetMonths: 3,
    availableCredit: m(500_000),
    ...overrides,
  };
}

/** Asserts the result is a successful, KNOWN capacity -- a regression to unknown fails. */
function knownCapacity(result: Result<RepaymentCapacityResult>): Money {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.error.message);
  expect(result.value.capacity.kind).toBe("known");
  if (result.value.capacity.kind !== "known") throw new Error("expected known capacity");
  return result.value.capacity.value;
}

describe("calculateRepaymentCapacity", () => {
  it("computes the surplus after itemized obligations exactly once", () => {
    expect(knownCapacity(calculateRepaymentCapacity(input())).equals(m(45_000))).toBe(true);
  });

  it("never increases capacity when an obligation is added", () => {
    const base = knownCapacity(calculateRepaymentCapacity(input()));
    const more = knownCapacity(
      calculateRepaymentCapacity(input({ existingObligations: [known(m(5_000)), known(m(7_000))] })),
    );
    expect(more.lessThanOrEqual(base)).toBe(true);
  });

  it("is independent of available credit", () => {
    const low = knownCapacity(calculateRepaymentCapacity(input({ availableCredit: m(0) })));
    const high = knownCapacity(calculateRepaymentCapacity(input({ availableCredit: m(9_999_999) })));
    expect(low.equals(high)).toBe(true);
  });

  it("is independent of emergency liquidity (reported only as a gap)", () => {
    const thin = calculateRepaymentCapacity(input({ emergencyLiquidity: m(0) }));
    const funded = calculateRepaymentCapacity(input({ emergencyLiquidity: m(120_000) }));
    expect(knownCapacity(thin).equals(knownCapacity(funded))).toBe(true);
    expect(thin.ok && thin.value.liquidityGap?.equals(m(120_000))).toBe(true);
    expect(funded.ok && funded.value.liquidityGap?.isZero()).toBe(true);
  });

  it("reports a liquidity constraint without subtracting it", () => {
    const result = calculateRepaymentCapacity(input({ emergencyLiquidity: m(0) }));
    expect(result.ok && result.value.bindingConstraint).toBe("liquidity");
    expect(knownCapacity(result).equals(m(45_000))).toBe(true);
  });

  it("returns an explicit unknown -- never zero -- when income is missing", () => {
    const result = calculateRepaymentCapacity(input({ monthlyIncome: unknown("income_unavailable") }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.capacity.kind).toBe("unknown");
    if (result.value.capacity.kind === "unknown") expect(result.value.capacity.reason).toBe("income_unavailable");
    expect(result.value.bindingConstraint).toBe("unknown");
  });

  it("propagates the unknown reason of essential expenses and debt minimums", () => {
    const essential = calculateRepaymentCapacity(
      input({ essentialExpenses: unknown("essential_expenses_unavailable") }),
    );
    expect(essential.ok && essential.value.capacity.kind === "unknown").toBe(true);
    if (essential.ok && essential.value.capacity.kind === "unknown") {
      expect(essential.value.capacity.reason).toBe("essential_expenses_unavailable");
    }

    const minimums = calculateRepaymentCapacity(input({ debtMinimums: unknown("obligations_unavailable") }));
    expect(minimums.ok && minimums.value.capacity.kind === "unknown").toBe(true);
  });

  it("propagates an unknown obligation reason", () => {
    const result = calculateRepaymentCapacity(
      input({ existingObligations: [known(m(1)), unknown("obligations_unavailable")] }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.capacity.kind).toBe("unknown");
    if (result.value.capacity.kind === "unknown") {
      expect(result.value.capacity.reason).toBe("obligations_unavailable");
    }
  });

  it("yields zero capacity for negative surplus", () => {
    const result = calculateRepaymentCapacity(input({ monthlyIncome: known(m(30_000)) }));
    expect(knownCapacity(result).isZero()).toBe(true);
    expect(result.ok && result.value.bindingConstraint).toBe("obligations");
    expect(result.ok && result.value.surplus?.isNegative()).toBe(true);
  });

  it("evaluates a proposed extra repayment against capacity", () => {
    const affordable = calculateRepaymentCapacity(input({ proposedExtraRepayment: m(20_000) }));
    const tooBig = calculateRepaymentCapacity(input({ proposedExtraRepayment: m(60_000) }));
    expect(affordable.ok && affordable.value.proposedAffordable).toBe(true);
    expect(tooBig.ok && tooBig.value.proposedAffordable).toBe(false);
    expect(tooBig.ok && tooBig.value.proposedShortfall?.equals(m(15_000))).toBe(true);
  });

  it("rejects mixed currencies, malformed currency and invalid emergency targets", () => {
    const mixed = calculateRepaymentCapacity(input({ emergencyLiquidity: usd(1) }));
    expect(mixed.ok).toBe(false);
    if (!mixed.ok) expect(mixed.error.code).toBe("currency_mismatch");

    const malformed = calculateRepaymentCapacity(input({ currency: "inr" }));
    expect(malformed.ok).toBe(false);

    const invalid = calculateRepaymentCapacity(input({ emergencyTargetMonths: -1 }));
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.error.code).toBe("invalid_terms");
  });

  it("documents that obligations are caller-deduplicated", () => {
    // The domain cannot detect two views of the same obligation; passing one twice
    // subtracts it twice. This test records that contract rather than hiding it.
    const once = knownCapacity(calculateRepaymentCapacity(input({ existingObligations: [known(m(5_000))] })));
    const twice = knownCapacity(
      calculateRepaymentCapacity(input({ existingObligations: [known(m(5_000)), known(m(5_000))] })),
    );
    expect(once.subtract(twice).equals(m(5_000))).toBe(true);
  });
});
