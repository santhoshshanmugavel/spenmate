import { describe, expect, it } from "vitest";
import { Money } from "./Money.js";
import {
  comparePayoffStrategies,
  generateDebtFreePlan,
  simulateExtraRepayment,
  simulatePayoff,
  type DebtInput,
} from "./loanPayoff.js";

const INR = "INR";
const m = (minor: number) => Money.fromMinorUnits(BigInt(minor), INR);

const smallLowRate: DebtInput = { id: "a", balance: m(100_000), annualRateBps: 600, minimumPayment: m(5_000) };
const largeHighRate: DebtInput = { id: "b", balance: m(1_000_000), annualRateBps: 1800, minimumPayment: m(20_000) };
const debts = [smallLowRate, largeHighRate];

describe("strategy comparison", () => {
  it("never makes avalanche cost more interest than snowball", () => {
    const result = comparePayoffStrategies({ debts, extraMonthly: m(5_000) });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const avalanche = result.value.results.find((r) => r.strategy === "avalanche");
    const snowball = result.value.results.find((r) => r.strategy === "snowball");
    expect(avalanche && snowball).toBeTruthy();
    expect(avalanche!.totalInterest.lessThanOrEqual(snowball!.totalInterest)).toBe(true);
    expect(result.value.best).toBe("avalanche");
  });

  it("makes every strategy identical when there is no extra payment", () => {
    const result = comparePayoffStrategies({ debts, extraMonthly: m(0) });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const [first, ...rest] = result.value.results;
    for (const other of rest) {
      expect(other.totalInterest.equals(first!.totalInterest)).toBe(true);
      expect(other.months).toBe(first!.months);
    }
  });

  it("is independent of input array order", () => {
    const forward = simulatePayoff({ debts, extraMonthly: m(5_000), strategy: "avalanche" });
    const reversed = simulatePayoff({ debts: [...debts].reverse(), extraMonthly: m(5_000), strategy: "avalanche" });
    expect(forward.ok && reversed.ok).toBe(true);
    if (!forward.ok || !reversed.ok) return;
    expect(reversed.value.totalInterest.equals(forward.value.totalInterest)).toBe(true);
    expect(reversed.value.months).toBe(forward.value.months);
  });

  it("never increases interest or duration with a larger extra payment", () => {
    const base = simulatePayoff({ debts, extraMonthly: m(0), strategy: "snowball" });
    const more = simulatePayoff({ debts, extraMonthly: m(10_000), strategy: "snowball" });
    expect(base.ok && more.ok).toBe(true);
    if (!base.ok || !more.ok) return;
    expect(more.value.totalInterest.lessThanOrEqual(base.value.totalInterest)).toBe(true);
    expect(more.value.months).toBeLessThanOrEqual(base.value.months);
  });

  it("rejects a custom order that is not a full permutation", () => {
    const result = comparePayoffStrategies({
      debts,
      extraMonthly: m(1_000),
      customOrder: ["a"],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("invalid_order");
  });

  it("fails instead of looping when payments cannot cover interest", () => {
    const result = simulatePayoff({
      debts: [{ id: "x", balance: m(100_000), annualRateBps: 2400, minimumPayment: m(1_000) }],
      extraMonthly: m(0),
      strategy: "avalanche",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("payment_below_interest");
  });
});

describe("extra repayment simulation", () => {
  it("returns the baseline unchanged when there is no extra payment", () => {
    const result = simulateExtraRepayment({ debts, extraMonthly: m(0) });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.interestSaved.isZero()).toBe(true);
    expect(result.value.monthsSaved).toBe(0);
    expect(result.value.withExtra.totalInterest.equals(result.value.baseline.totalInterest)).toBe(true);
  });

  it("reports non-negative savings from an extra payment", () => {
    const result = simulateExtraRepayment({ debts, extraMonthly: m(10_000) });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.interestSaved.isNegative()).toBe(false);
    expect(result.value.monthsSaved).toBeGreaterThanOrEqual(0);
  });

  it("reports non-negative savings from a lump sum and requires its month", () => {
    const result = simulateExtraRepayment({ debts, extraMonthly: m(0), lumpSum: m(50_000), lumpSumMonth: 2 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.interestSaved.isNegative()).toBe(false);

    const missingMonth = simulateExtraRepayment({ debts, extraMonthly: m(0), lumpSum: m(50_000) });
    expect(missingMonth.ok).toBe(false);
  });
});

describe("debt-free plan", () => {
  it("allocates exactly the monthly payment and ends at zero", () => {
    const result = generateDebtFreePlan({
      debts,
      capacityMonthly: m(30_000),
      strategy: "avalanche",
      startDate: "2026-01-01",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.feasible).toBe(true);
    expect(result.value.debtFreeMonth).toBe(result.value.months.length);
    expect(result.value.debtFreeDate).toBeDefined();

    for (const month of result.value.months) {
      const allocated = Money.sum(
        INR,
        month.allocations.map((a) => a.amount),
      );
      expect(allocated.equals(month.payment)).toBe(true);
      expect(month.remainingBalance.isNegative()).toBe(false);
    }
    const last = result.value.months.at(-1);
    expect(last?.remainingBalance.isZero()).toBe(true);
  });

  it("returns a minimum-only plan flagged infeasible when capacity is below minimums", () => {
    const result = generateDebtFreePlan({
      debts,
      capacityMonthly: m(1_000),
      strategy: "snowball",
      startDate: "2026-01-01",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.feasible).toBe(false);
    expect(result.value.reason).toBe("capacity_below_minimums");
    expect(result.value.months.length).toBeGreaterThan(0);
  });

  it("reports horizon exhaustion instead of inventing a payoff date", () => {
    const result = generateDebtFreePlan({
      debts,
      capacityMonthly: m(30_000),
      strategy: "avalanche",
      startDate: "2026-01-01",
      horizonMonths: 1,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.feasible).toBe(false);
    expect(result.value.reason).toBe("horizon_exceeded");
    expect(result.value.debtFreeDate).toBeUndefined();
  });

  it("computes capacity utilisation from the peak payment", () => {
    const result = generateDebtFreePlan({
      debts,
      capacityMonthly: m(30_000),
      strategy: "avalanche",
      startDate: "2026-01-01",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.capacityUtilizationBps).toBeGreaterThan(0);
    expect(result.value.capacityUtilizationBps).toBeLessThanOrEqual(10_000);
  });
});

describe("input safety and determinism", () => {
  it("rejects a negative extra payment instead of increasing debt", () => {
    const result = simulatePayoff({ debts, extraMonthly: m(-1_000), strategy: "avalanche" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("negative_amount");
  });

  it("rejects an extra payment in a different currency", () => {
    const result = simulatePayoff({
      debts,
      extraMonthly: Money.fromMinorUnits(1_000n, "USD"),
      strategy: "avalanche",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("currency_mismatch");
  });

  it("rejects a negative lump sum and a lump-sum month outside the horizon", () => {
    expect(simulateExtraRepayment({ debts, extraMonthly: m(0), lumpSum: m(-1), lumpSumMonth: 1 }).ok).toBe(false);
    expect(simulateExtraRepayment({ debts, extraMonthly: m(0), lumpSum: m(1), lumpSumMonth: 0 }).ok).toBe(false);
  });

  it("rejects an invalid horizon", () => {
    const result = simulatePayoff({ debts, extraMonthly: m(0), strategy: "avalanche", maxMonths: 0 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("invalid_terms");
  });

  it("emits payoff order deterministically even when debts close the same month", () => {
    const twinA: DebtInput = { id: "a", balance: m(100_000), annualRateBps: 1200, minimumPayment: m(50_000) };
    const twinB: DebtInput = { id: "b", balance: m(100_000), annualRateBps: 1200, minimumPayment: m(50_000) };
    const forward = simulatePayoff({ debts: [twinA, twinB], extraMonthly: m(0), strategy: "avalanche" });
    const reversed = simulatePayoff({ debts: [twinB, twinA], extraMonthly: m(0), strategy: "avalanche" });
    expect(forward.ok && reversed.ok).toBe(true);
    if (!forward.ok || !reversed.ok) return;
    expect(forward.value.payoffOrder.map((e) => e.debtId)).toEqual(["a", "b"]);
    expect(reversed.value.payoffOrder.map((e) => e.debtId)).toEqual(["a", "b"]);
  });

  it("fails when one debt grows while another's overpayment hides it", () => {
    const growing: DebtInput = { id: "grows", balance: m(100_000), annualRateBps: 600, minimumPayment: m(100) };
    const masking: DebtInput = { id: "mask", balance: m(1_000_000), annualRateBps: 1200, minimumPayment: m(20_000) };
    const result = simulatePayoff({ debts: [growing, masking], extraMonthly: m(0), strategy: "avalanche" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("payment_below_interest");
  });

  it("includes a lump sum in total cash paid", () => {
    const single: DebtInput = { id: "s", balance: m(500_000), annualRateBps: 1200, minimumPayment: m(20_000) };
    const result = simulateExtraRepayment({ debts: [single], extraMonthly: m(0), lumpSum: m(10_000), lumpSumMonth: 1 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.withExtra.totalPaid.equals(result.value.baseline.totalPaid.subtract(result.value.interestSaved))).toBe(
      true,
    );
  });

  it("handles an empty debt list in the supplied currency", () => {
    const result = simulatePayoff({ debts: [], extraMonthly: m(0), strategy: "avalanche" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.months).toBe(0);
    expect(result.value.totalInterest.equals(Money.zero("INR"))).toBe(true);
  });
});
