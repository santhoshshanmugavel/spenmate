import { describe, expect, it } from "vitest";
import { Money } from "./Money.js";
import { addLoanPeriods, amortizeLoan, installmentDueDate } from "./loanAmortization.js";

const INR = "INR";
const m = (minor: number) => Money.fromMinorUnits(BigInt(minor), INR);

describe("amortizeLoan", () => {
  it("conserves principal and ends at exactly zero", () => {
    const result = amortizeLoan({
      principal: m(1_000_000),
      annualRateBps: 1200,
      installment: m(100_000),
      frequency: "monthly",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const { installments, totalInterest, totalPaid } = result.value;
    const principalSum = Money.sum(
      INR,
      installments.map((i) => i.principal),
    );
    expect(principalSum.equals(m(1_000_000))).toBe(true);
    expect(installments.at(-1)?.closingBalance.isZero()).toBe(true);
    expect(totalPaid.equals(totalInterest.add(m(1_000_000)))).toBe(true);

    for (let index = 1; index < installments.length; index++) {
      expect(installments[index]!.openingBalance.equals(installments[index - 1]!.closingBalance)).toBe(true);
    }
    for (const installment of installments) {
      expect(installment.closingBalance.isNegative()).toBe(false);
      expect(installment.payment.equals(installment.principal.add(installment.interest))).toBe(true);
    }
  });

  it("charges no interest at 0% and lets the final installment absorb the remainder", () => {
    const result = amortizeLoan({
      principal: m(100_000),
      annualRateBps: 0,
      installment: m(30_000),
      frequency: "monthly",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.periods).toBe(4);
    expect(result.value.totalInterest.isZero()).toBe(true);
    expect(result.value.installments.map((i) => i.payment.amountMinorUnits).map(String)).toEqual([
      "30000",
      "30000",
      "30000",
      "10000",
    ]);
  });

  it("pays off in one installment when the payment exceeds the balance", () => {
    const result = amortizeLoan({
      principal: m(100_000),
      annualRateBps: 1200,
      installment: m(1_000_000),
      frequency: "monthly",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.periods).toBe(1);
    expect(result.value.installments[0]!.closingBalance.isZero()).toBe(true);
    expect(result.value.installments[0]!.interest.equals(m(1_000))).toBe(true);
  });

  it("fails when the installment cannot cover interest", () => {
    const result = amortizeLoan({
      principal: m(1_000_000),
      annualRateBps: 1200,
      installment: m(10_000),
      frequency: "monthly",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("payment_below_interest");
  });

  it("fails when the schedule exceeds its cap", () => {
    const result = amortizeLoan({
      principal: m(10_000_000),
      annualRateBps: 1200,
      installment: m(100_001),
      frequency: "monthly",
      maxInstallments: 2,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("term_exceeds_cap");
  });

  it("rejects an invalid rate", () => {
    const result = amortizeLoan({
      principal: m(100_000),
      annualRateBps: 10_001,
      installment: m(10_000),
      frequency: "monthly",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("invalid_rate");
  });

  it("rejects a currency mismatch", () => {
    const result = amortizeLoan({
      principal: m(100_000),
      annualRateBps: 1200,
      installment: Money.fromMinorUnits(10_000n, "USD"),
      frequency: "monthly",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("currency_mismatch");
  });

  it("returns an empty schedule for zero principal", () => {
    const result = amortizeLoan({
      principal: Money.zero(INR),
      annualRateBps: 1200,
      installment: m(1),
      frequency: "monthly",
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.periods).toBe(0);
  });
});

describe("schedule dates", () => {
  it("clamps month-end dates without cascading", () => {
    const feb2025 = addLoanPeriods("2025-01-31", "monthly", 1);
    expect(feb2025.ok && feb2025.value).toBe("2025-02-28");

    const feb2024 = addLoanPeriods("2024-01-31", "monthly", 1);
    expect(feb2024.ok && feb2024.value).toBe("2024-02-29");

    const mar = addLoanPeriods("2024-01-31", "monthly", 2);
    expect(mar.ok && mar.value).toBe("2024-03-31");
  });

  it("advances weekly and biweekly frequencies by exact days", () => {
    const weekly = addLoanPeriods("2026-01-01", "weekly", 2);
    expect(weekly.ok && weekly.value).toBe("2026-01-15");
    const biweekly = addLoanPeriods("2026-01-01", "biweekly", 2);
    expect(biweekly.ok && biweekly.value).toBe("2026-01-29");
  });

  it("supports zero periods and rejects malformed dates", () => {
    const same = addLoanPeriods("2026-01-01", "monthly", 0);
    expect(same.ok && same.value).toBe("2026-01-01");
    expect(addLoanPeriods("01-01-2026", "monthly", 1).ok).toBe(false);
  });

  it("computes an installment due date by offset", () => {
    const due = installmentDueDate("2026-01-31", "monthly", 1);
    expect(due.ok && due.value).toBe("2026-02-28");
  });
});

describe("additional amortization coverage", () => {
  it("never increases interest with a larger installment", () => {
    const base = amortizeLoan({ principal: m(1_000_000), annualRateBps: 1200, installment: m(100_000), frequency: "monthly" });
    const more = amortizeLoan({ principal: m(1_000_000), annualRateBps: 1200, installment: m(150_000), frequency: "monthly" });
    expect(base.ok && more.ok).toBe(true);
    if (!base.ok || !more.ok) return;
    expect(more.value.totalInterest.lessThanOrEqual(base.value.totalInterest)).toBe(true);
    expect(more.value.periods).toBeLessThanOrEqual(base.value.periods);
  });

  it("amortizes quarterly schedules to exactly zero", () => {
    const result = amortizeLoan({ principal: m(1_000_000), annualRateBps: 1200, installment: m(300_000), frequency: "quarterly" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.installments.at(-1)?.closingBalance.isZero()).toBe(true);
  });

  it("accepts a schedule exactly at the cap and rejects one past it", () => {
    const exact = amortizeLoan({ principal: m(100_000), annualRateBps: 0, installment: m(10_000), frequency: "monthly", maxInstallments: 10 });
    expect(exact.ok).toBe(true);
    if (exact.ok) expect(exact.value.periods).toBe(10);

    const past = amortizeLoan({ principal: m(100_000), annualRateBps: 0, installment: m(10_000), frequency: "monthly", maxInstallments: 9 });
    expect(past.ok).toBe(false);
  });

  it("rejects negative and non-integer rates", () => {
    expect(amortizeLoan({ principal: m(1), annualRateBps: -1, installment: m(1), frequency: "monthly" }).ok).toBe(false);
    expect(amortizeLoan({ principal: m(1), annualRateBps: 1.5, installment: m(1), frequency: "monthly" }).ok).toBe(false);
  });

  it("keeps the currency check even when principal is zero", () => {
    const result = amortizeLoan({
      principal: Money.zero(INR),
      annualRateBps: 1200,
      installment: Money.fromMinorUnits(1n, "USD"),
      frequency: "monthly",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("currency_mismatch");
  });
});

describe("schedule date edge cases", () => {
  it("handles December 31 and leap-day yearly offsets", () => {
    const jan = addLoanPeriods("2025-12-31", "monthly", 1);
    expect(jan.ok && jan.value).toBe("2026-01-31");
    const yearly = addLoanPeriods("2024-02-29", "yearly", 1);
    expect(yearly.ok && yearly.value).toBe("2025-02-28");
  });

  it("handles quarterly and every-2-months offsets", () => {
    const q = addLoanPeriods("2026-01-31", "quarterly", 1);
    expect(q.ok && q.value).toBe("2026-04-30");
    const two = addLoanPeriods("2026-01-31", "every_2_months", 1);
    expect(two.ok && two.value).toBe("2026-03-31");
  });

  it("rejects impossible calendar dates instead of normalising them", () => {
    expect(addLoanPeriods("2026-02-30", "monthly", 1).ok).toBe(false);
  });
});
