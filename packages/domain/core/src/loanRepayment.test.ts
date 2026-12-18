import { describe, expect, it } from "vitest";
import { Money } from "./Money.js";
import { known } from "./loanTypes.js";
import {
  allocateRepayment,
  allocationKnownTotal,
  allocationRemainder,
  canReverse,
  expenseAllocated,
  isAllocationFullyAccounted,
  linkReversal,
  principalAllocated,
  repaymentFingerprint,
  validateRepayment,
  type LoanRepayment,
  type RepaymentAllocation,
} from "./loanRepayment.js";

const INR = "INR";
const m = (minor: number) => Money.fromMinorUnits(BigInt(minor), INR);
const usd = (minor: number) => Money.fromMinorUnits(BigInt(minor), "USD");

function allocation(lines: Array<[("principal" | "interest" | "fees" | "penalties"), number]>): RepaymentAllocation {
  const result = allocateRepayment({
    amount: m(lines.reduce((sum, [, amount]) => sum + amount, 0)),
    lines: lines.map(([component, amount]) => ({ component, amount: m(amount) })),
  });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

function repayment(overrides: Partial<LoanRepayment> = {}): LoanRepayment {
  return {
    id: "r1",
    loanId: "l1",
    ownerId: "u1",
    amount: m(10_000),
    paidOn: "2026-01-10",
    kind: "installment",
    allocation: allocation([
      ["principal", 7_000],
      ["interest", 3_000],
    ]),
    ...overrides,
  };
}

describe("allocateRepayment", () => {
  it("accepts a fully known split", () => {
    const result = allocateRepayment({
      amount: m(10_000),
      lines: [
        { component: "principal", amount: m(7_000) },
        { component: "interest", amount: m(3_000) },
      ],
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.unresolved.kind).toBe("known");
  });

  it("requires an explicit reason when the split is incomplete", () => {
    const result = allocateRepayment({
      amount: m(10_000),
      lines: [{ component: "interest", amount: m(3_000) }],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("invalid_allocation");
  });

  it("keeps the unresolved remainder unknown with a reason", () => {
    const result = allocateRepayment({
      amount: m(10_000),
      lines: [{ component: "interest", amount: m(3_000) }],
      unresolvedReason: "allocation_unknown",
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.unresolved.kind).toBe("unknown");
      if (result.value.unresolved.kind === "unknown") {
        expect(result.value.unresolved.reason).toBe("allocation_unknown");
      }
    }
  });

  it("rejects allocations larger than the repayment", () => {
    const result = allocateRepayment({
      amount: m(10_000),
      lines: [{ component: "principal", amount: m(10_001) }],
    });
    expect(result.ok).toBe(false);
  });

  it("rejects duplicate components", () => {
    const result = allocateRepayment({
      amount: m(10_000),
      lines: [
        { component: "principal", amount: m(5_000) },
        { component: "principal", amount: m(5_000) },
      ],
    });
    expect(result.ok).toBe(false);
  });

  it("rejects a non-positive repayment amount", () => {
    const result = allocateRepayment({ amount: Money.zero(INR), lines: [] });
    expect(result.ok).toBe(false);
  });

  it("rejects mixed currencies", () => {
    const result = allocateRepayment({
      amount: m(10_000),
      lines: [{ component: "principal", amount: usd(1) }],
    });
    expect(result.ok).toBe(false);
  });
});

describe("allocation accounting", () => {
  it("reduces principal only by the explicitly allocated principal", () => {
    const partial = allocateRepayment({
      amount: m(10_000),
      lines: [{ component: "interest", amount: m(3_000) }],
      unresolvedReason: "allocation_unknown",
    });
    expect(partial.ok).toBe(true);
    if (!partial.ok) return;
    // The unresolved 7,000 must never be treated as principal.
    expect(principalAllocated(partial.value).isZero()).toBe(true);
    expect(expenseAllocated(partial.value).equals(m(3_000))).toBe(true);
    const remainder = allocationRemainder(m(10_000), partial.value);
    expect(remainder.kind).toBe("unknown");
    expect(isAllocationFullyAccounted(m(10_000), partial.value)).toBe(false);
  });

  it("keeps the repayment currency when there are no allocation lines", () => {
    const result = allocateRepayment({
      amount: usd(10_000),
      lines: [],
      unresolvedReason: "allocation_unknown",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(principalAllocated(result.value).currencyCode).toBe("USD");
    expect(principalAllocated(result.value).isZero()).toBe(true);
    expect(expenseAllocated(result.value).currencyCode).toBe("USD");
  });

  it("sums known lines and recognises a complete allocation", () => {
    const full = allocation([
      ["principal", 7_000],
      ["interest", 2_500],
      ["fees", 400],
      ["penalties", 100],
    ]);
    expect(allocationKnownTotal(full).equals(m(10_000))).toBe(true);
    expect(isAllocationFullyAccounted(m(10_000), full)).toBe(true);
    expect(expenseAllocated(full).equals(m(3_000))).toBe(true);
  });
});

describe("repayment identity and reversal", () => {
  it("produces a stable fingerprint and distinguishes payments", () => {
    const a = repaymentFingerprint({ loanId: "l1", amount: m(10_000), paidOn: "2026-01-10", linkedTransactionId: "t1" });
    const b = repaymentFingerprint({ loanId: "l1", amount: m(10_000), paidOn: "2026-01-10", linkedTransactionId: "t1" });
    const c = repaymentFingerprint({ loanId: "l1", amount: m(10_000), paidOn: "2026-01-11", linkedTransactionId: "t1" });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it("validates a repayment and requires reversals to reference an original", () => {
    expect(validateRepayment(repayment()).ok).toBe(true);
    const bad = validateRepayment(repayment({ kind: "reversal" }));
    expect(bad.ok).toBe(false);
  });

  it("rejects a hand-built allocation whose remainder does not reconcile", () => {
    const bad = validateRepayment(
      repayment({
        allocation: {
          currency: "INR",
          lines: [{ component: "principal", amount: m(5_000) }],
          unresolved: known(m(1)),
        },
      }),
    );
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.code).toBe("invalid_allocation");
  });

  it("rejects a hand-built allocation with a mixed-currency line", () => {
    const bad = validateRepayment(
      repayment({
        allocation: {
          currency: "INR",
          lines: [{ component: "principal", amount: usd(1) }],
          unresolved: known(m(9_999)),
        },
      }),
    );
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.code).toBe("currency_mismatch");
  });

  it("marks the original reversed without deleting it", () => {
    const original = repayment();
    const reversal = repayment({
      id: "r2",
      kind: "reversal",
      corrects: original.id,
      amount: original.amount,
      allocation: allocation([["principal", 10_000]]),
    });
    const linked = linkReversal(original, reversal);
    expect(linked.ok).toBe(true);
    if (linked.ok) {
      expect(linked.value.original.reversedBy).toBe("r2");
      expect(canReverse(linked.value.original)).toBe(false);
    }
  });

  it("refuses a second reversal", () => {
    const reversed = repayment({ reversedBy: "r2" });
    const reversal = repayment({ id: "r3", kind: "reversal", corrects: reversed.id });
    const linked = linkReversal(reversed, reversal);
    expect(linked.ok).toBe(false);
  });

  it("refuses a reversal that does not match the original", () => {
    const original = repayment();
    const reversal = repayment({ id: "r2", kind: "reversal", corrects: original.id, amount: m(1) });
    const linked = linkReversal(original, reversal);
    expect(linked.ok).toBe(false);
  });
});
