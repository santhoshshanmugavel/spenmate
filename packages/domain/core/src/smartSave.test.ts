import { describe, it, expect } from "vitest";
import { Money } from "./Money.js";
import {
  calculateSmartSaveContribution,
  calculateConfirmedReservation,
  INR_SMART_SAVE_CONFIG,
  type SmartSavePool,
} from "./smartSave.js";

// Helper: create INR Money from paise (minor units)
function inr(paise: bigint): Money {
  return Money.fromMinorUnits(paise, "INR");
}

// Helper: extract result minor units (null check included)
function contrib(paise: bigint): bigint | null {
  const result = calculateSmartSaveContribution(inr(paise), INR_SMART_SAVE_CONFIG);
  return result === null ? null : result.amountMinorUnits;
}

describe("calculateSmartSaveContribution — INR", () => {
  describe("exclusion (below ₹6)", () => {
    it("₹0 is excluded", () => expect(contrib(0n)).toBeNull());
    it("₹5.99 (599 paise) is excluded", () => expect(contrib(599n)).toBeNull());
    it("1 paise is excluded", () => expect(contrib(1n)).toBeNull());
  });

  describe("Tier 1 (₹6–₹99.99): roundUp(₹10) + ₹10 fixed", () => {
    it("₹6.00 (600): roundUp=400, fixed=1000 → 1400 paise", () => {
      expect(contrib(600n)).toBe(1400n);
    });

    it("₹9.00 (900): roundUp=100, fixed=1000 → 1100 paise", () => {
      expect(contrib(900n)).toBe(1100n);
    });

    it("₹10.00 (1000): roundUp=0 (exact multiple), fixed=1000 → 1000 paise", () => {
      expect(contrib(1000n)).toBe(1000n);
    });

    it("₹10.01 (1001): roundUp=999, fixed=1000 → 1999 paise", () => {
      expect(contrib(1001n)).toBe(1999n);
    });

    it("₹50.00 (5000): roundUp=0, fixed=1000 → 1000 paise", () => {
      expect(contrib(5000n)).toBe(1000n);
    });

    it("₹99.00 (9900): roundUp=100, fixed=1000 → 1100 paise", () => {
      expect(contrib(9900n)).toBe(1100n);
    });

    it("₹99.99 (9999): roundUp=1, fixed=1000 → 1001 paise (Tier 1 upper bound)", () => {
      expect(contrib(9999n)).toBe(1001n);
    });
  });

  describe("Tier 2 (₹100–₹999.99): roundUp(₹10) + ₹20 fixed", () => {
    it("₹100.00 (10000): roundUp=0, fixed=2000 → 2000 paise (Tier 2 lower bound)", () => {
      expect(contrib(10000n)).toBe(2000n);
    });

    it("₹100.01 (10001): roundUp=999, fixed=2000 → 2999 paise", () => {
      expect(contrib(10001n)).toBe(2999n);
    });

    it("₹500.00 (50000): roundUp=0, fixed=2000 → 2000 paise", () => {
      expect(contrib(50000n)).toBe(2000n);
    });

    it("₹999.00 (99900): roundUp=100, fixed=2000 → 2100 paise", () => {
      expect(contrib(99900n)).toBe(2100n);
    });

    it("₹999.99 (99999): roundUp=1, fixed=2000 → 2001 paise (Tier 2 upper bound)", () => {
      expect(contrib(99999n)).toBe(2001n);
    });
  });

  describe("Tier 3 (₹1,000–₹9,999.99): roundUp(₹10) + 1% + ₹50 fixed", () => {
    it("₹1,000.00 (100000): roundUp=0, 1%=1000, fixed=5000 → 6000 paise", () => {
      expect(contrib(100000n)).toBe(6000n);
    });

    it("₹1,350.00 (135000): roundUp=0, 1%=1350, fixed=5000 → 6350 paise", () => {
      // 135000 % 1000 = 0 (exact), 135000 * 1/100 = 1350.00 exact
      expect(contrib(135000n)).toBe(6350n);
    });

    it("₹9,999.00 (999900): roundUp=100, 1%=9999, fixed=5000 → 15099 paise", () => {
      // 999900 % 1000 = 900 → roundUp=100
      // 999900 * 1/100 = 9999.00 exact → 9999
      expect(contrib(999900n)).toBe(15099n);
    });

    it("₹9,999.99 (999999): roundUp=1, 1%≈10000 (banker's round up), fixed=5000 → 15001", () => {
      // 999999 / 100 = 9999 remainder 99 → twiceRem=198 > 100 → round up to 10000
      expect(contrib(999999n)).toBe(15001n);
    });

    it("₹1,100.50 (110050): 1% banker round-down (even quotient at midpoint)", () => {
      // 110050 / 100 = 1100 rem 50 → twiceRem=100 === den → q=1100 even → round down → 1100
      // roundUp: 110050 % 1000 = 50 → roundUp = 950
      // total = 950 + 1100 + 5000 = 7050
      expect(contrib(110050n)).toBe(7050n);
    });

    it("₹1,101.50 (110150): 1% banker round-up (odd quotient at midpoint)", () => {
      // 110150 / 100 = 1101 rem 50 → twiceRem=100 === den → q=1101 odd → round up → 1102
      // roundUp: 110150 % 1000 = 150 → roundUp = 850
      // total = 850 + 1102 + 5000 = 6952
      expect(contrib(110150n)).toBe(6952n);
    });
  });

  describe("Tier 4 (₹10,000+): roundUp(₹10) + 1% + ₹100 fixed", () => {
    it("₹10,000.00 (1000000): roundUp=0, 1%=10000, fixed=10000 → 20000 paise", () => {
      expect(contrib(1000000n)).toBe(20000n);
    });

    it("₹10,001.00 (1000100): roundUp=900, 1%=10001, fixed=10000 → 20901 paise", () => {
      // 1000100 % 1000 = 100 → roundUp = 900
      // 1000100 * 1/100 = 10001 exact
      expect(contrib(1000100n)).toBe(20901n);
    });

    it("₹50,000.00 (5000000): roundUp=0, 1%=50000, fixed=10000 → 60000 paise", () => {
      expect(contrib(5000000n)).toBe(60000n);
    });

    it("large amount ₹1,00,000.00 (10000000): roundUp=0, 1%=100000, fixed=10000 → 110000 paise", () => {
      expect(contrib(10000000n)).toBe(110000n);
    });
  });

  describe("tier boundary exactness", () => {
    it("599 → null, 600 → Tier 1", () => {
      expect(contrib(599n)).toBeNull();
      expect(contrib(600n)).not.toBeNull();
    });

    it("9999 → Tier 1, 10000 → Tier 2", () => {
      const t1 = contrib(9999n)!;
      const t2 = contrib(10000n)!;
      // Tier 1 fixed = 1000, Tier 2 fixed = 2000
      expect(t1).toBe(1001n);  // roundUp=1 + fixed=1000
      expect(t2).toBe(2000n);  // roundUp=0 + fixed=2000
    });

    it("99999 → Tier 2, 100000 → Tier 3", () => {
      const t2 = contrib(99999n)!;
      const t3 = contrib(100000n)!;
      expect(t2).toBe(2001n);  // roundUp=1 + fixed=2000
      expect(t3).toBe(6000n);  // roundUp=0 + 1%*100000=1000 + fixed=5000
    });

    it("999999 → Tier 3, 1000000 → Tier 4", () => {
      const t3 = contrib(999999n)!;
      const t4 = contrib(1000000n)!;
      // t3: roundUp=1, 1%=10000(banker round up), fixed=5000 → 15001
      // t4: roundUp=0, 1%=10000, fixed=10000 → 20000
      expect(t3).toBe(15001n);
      expect(t4).toBe(20000n);
    });
  });

  describe("multi-currency independence", () => {
    it("USD config works independently of INR config", () => {
      // A minimal USD config for testing
      const USD_CONFIG = {
        currency: "USD",
        exclusionThresholdMinor: 600n, // $6.00
        tiers: [
          {
            minAmountMinor: 600n,
            maxAmountMinor: 9999n,
            roundUpToMinor: 1000n,
            fixedContributionMinor: 1000n,
            percentageNumerator: 0n,
            percentageDenominator: 1n,
          },
        ],
      };

      const amount = Money.fromMinorUnits(600n, "USD");
      const result = calculateSmartSaveContribution(amount, USD_CONFIG);
      expect(result).not.toBeNull();
      expect(result!.amountMinorUnits).toBe(1400n);
      expect(result!.currencyCode).toBe("USD");
    });
  });
});

describe("calculateConfirmedReservation", () => {
  it("captured - released - reversed (pending CC excluded)", () => {
    const pool: SmartSavePool = {
      userId: "user-1",
      currency: "INR",
      totalCapturedMinor: 10000n,
      totalPendingCcMinor: 5000n,  // never affects confirmed
      totalReleasedMinor: 2000n,
      totalReversedMinor: 1000n,
    };
    // 10000 - 2000 - 1000 = 7000 (pending CC excluded)
    expect(calculateConfirmedReservation(pool)).toBe(7000n);
  });

  it("empty pool returns zero", () => {
    const pool: SmartSavePool = {
      userId: "user-1",
      currency: "INR",
      totalCapturedMinor: 0n,
      totalPendingCcMinor: 0n,
      totalReleasedMinor: 0n,
      totalReversedMinor: 0n,
    };
    expect(calculateConfirmedReservation(pool)).toBe(0n);
  });

  it("fully released pool returns zero", () => {
    const pool: SmartSavePool = {
      userId: "user-1",
      currency: "INR",
      totalCapturedMinor: 10000n,
      totalPendingCcMinor: 0n,
      totalReleasedMinor: 7000n,
      totalReversedMinor: 3000n,
    };
    expect(calculateConfirmedReservation(pool)).toBe(0n);
  });
});
