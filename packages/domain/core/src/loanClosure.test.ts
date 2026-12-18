import { describe, expect, it } from "vitest";
import { Money } from "./Money.js";
import { estimateEarlyClosure } from "./loanClosure.js";
import { known, unknown } from "./loanTypes.js";

const INR = "INR";
const m = (minor: number) => Money.fromMinorUnits(BigInt(minor), INR);
const usd = (minor: number) => Money.fromMinorUnits(BigInt(minor), "USD");

const base = {
  outstandingPrincipal: m(1_000_000),
  annualRateBps: 1200,
  daysSinceLastPayment: 365,
  asOfDate: "2026-01-10",
} as const;

describe("estimateEarlyClosure", () => {
  it("accrues one year of interest exactly", () => {
    const result = estimateEarlyClosure(base);
    expect(result.ok).toBe(true);
    if (!result.ok || result.value.accruedInterest.kind !== "known") return;
    expect(result.value.accruedInterest.value.equals(m(120_000))).toBe(true);
  });

  it("is monotone in days and rate", () => {
    const baseline = estimateEarlyClosure(base);
    const short = estimateEarlyClosure({ ...base, daysSinceLastPayment: 100 });
    const long = estimateEarlyClosure({ ...base, daysSinceLastPayment: 200 });
    const cheap = estimateEarlyClosure({ ...base, annualRateBps: 600 });
    expect(short.ok && long.ok && cheap.ok && baseline.ok).toBe(true);
    if (!short.ok || !long.ok || !cheap.ok || !baseline.ok) return;
    if (
      short.value.accruedInterest.kind !== "known" ||
      long.value.accruedInterest.kind !== "known" ||
      cheap.value.accruedInterest.kind !== "known" ||
      baseline.value.accruedInterest.kind !== "known"
    ) {
      return;
    }
    expect(long.value.accruedInterest.value.greaterThan(short.value.accruedInterest.value)).toBe(true);
    expect(cheap.value.accruedInterest.value.lessThan(baseline.value.accruedInterest.value)).toBe(true);
  });

  it("keeps an unknown penalty unknown instead of zero", () => {
    const result = estimateEarlyClosure(base);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.penalty.kind).toBe("unknown");
    expect(result.value.foreclosureFee.kind).toBe("unknown");
    expect(result.value.totalPayoff.kind).toBe("unknown");
    if (result.value.totalPayoff.kind === "unknown") {
      expect(result.value.totalPayoff.reason).toBe("lender_penalty_unknown");
    }
    expect(result.value.isLenderQuote).toBe(false);
  });

  it("totals every component when all are supplied", () => {
    const result = estimateEarlyClosure({
      ...base,
      accruedInterest: known(m(110_000)),
      penalty: known(m(2_000)),
      foreclosureFee: known(m(500)),
    });
    expect(result.ok).toBe(true);
    if (!result.ok || result.value.totalPayoff.kind !== "known") return;
    expect(result.value.totalPayoff.value.equals(m(1_112_500))).toBe(true);
    expect(result.value.minimumPayoff.equals(m(1_110_000))).toBe(true);
  });

  it("reports a certain lower bound while the total is unknown", () => {
    const result = estimateEarlyClosure(base);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.minimumPayoff.equals(m(1_120_000))).toBe(true);
  });

  it("uses supplied accrued interest over the estimate", () => {
    const result = estimateEarlyClosure({ ...base, accruedInterest: known(m(1)) });
    expect(result.ok && result.value.minimumPayoff.equals(m(1_000_001))).toBe(true);
  });

  it("rejects invalid inputs", () => {
    expect(estimateEarlyClosure({ ...base, annualRateBps: 10_001 }).ok).toBe(false);
    expect(estimateEarlyClosure({ ...base, daysSinceLastPayment: -1 }).ok).toBe(false);
    expect(estimateEarlyClosure({ ...base, asOfDate: "10-01-2026" }).ok).toBe(false);
    expect(estimateEarlyClosure({ ...base, outstandingPrincipal: m(-1) }).ok).toBe(false);
    expect(estimateEarlyClosure({ ...base, penalty: known(usd(1)) }).ok).toBe(false);
  });

  it("does not treat an unknown accrued interest as zero", () => {
    const result = estimateEarlyClosure({ ...base, accruedInterest: unknown("rate_unavailable") });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.minimumPayoff.equals(m(1_000_000))).toBe(true);
    expect(result.value.totalPayoff.kind).toBe("unknown");
  });
});

describe("closure edge cases", () => {
  it("accrues zero for zero days or a zero rate", () => {
    const zeroDays = estimateEarlyClosure({ ...base, daysSinceLastPayment: 0 });
    const zeroRate = estimateEarlyClosure({ ...base, annualRateBps: 0 });
    expect(zeroDays.ok && zeroRate.ok).toBe(true);
    if (!zeroDays.ok || !zeroRate.ok) return;
    if (zeroDays.value.accruedInterest.kind === "known") {
      expect(zeroDays.value.accruedInterest.value.isZero()).toBe(true);
    }
    if (zeroRate.value.accruedInterest.kind === "known") {
      expect(zeroRate.value.accruedInterest.value.isZero()).toBe(true);
    }
  });

  it("echoes the as-of date and never claims to be a lender quote", () => {
    const result = estimateEarlyClosure(base);
    expect(result.ok && result.value.asOfDate).toBe("2026-01-10");
    expect(result.ok && result.value.isLenderQuote).toBe(false);
  });

  it("keeps the total unknown when accrued is known but a penalty is unknown", () => {
    const result = estimateEarlyClosure({ ...base, accruedInterest: known(m(1_000)) });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.totalPayoff.kind).toBe("unknown");
    expect(result.value.minimumPayoff.equals(m(1_001_000))).toBe(true);
  });
});
