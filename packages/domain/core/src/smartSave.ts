/**
 * Smart Save — domain types and contribution calculation engine.
 *
 * Smart Save is a PURELY VIRTUAL reservation. It never debits or credits
 * any bank account. The only money movement is the existing expense
 * transaction recorded by the user. Smart Save maintains a logical
 * "reserved" amount in a pool; the bank balance is unchanged by any
 * Smart Save operation.
 *
 * Locked calculation algorithm (MP13):
 *   Below exclusion threshold  → null (excluded)
 *   Tier 1 (₹6–₹99.99)        → roundUp(₹10) + ₹10 fixed
 *   Tier 2 (₹100–₹999.99)     → roundUp(₹10) + ₹20 fixed
 *   Tier 3 (₹1,000–₹9,999.99) → roundUp(₹10) + 1% of original + ₹50 fixed
 *   Tier 4 (₹10,000+)         → roundUp(₹10) + 1% of original + ₹100 fixed
 *
 * Thresholds and contribution amounts are expressed in minor units so the
 * engine works for any currency (config-driven). The INR defaults are the
 * canonical baseline.
 *
 * Governed by ADR-0002: all arithmetic uses bigint via Money.multiplyRational.
 * No Number multiplication, no Math.round, no /100 floating-point.
 */

import { Money, type CurrencyCode } from "./Money.js";

// ---------------------------------------------------------------------------
// Config types
// ---------------------------------------------------------------------------

/** Defines one contribution tier within a Smart Save config. */
export interface SmartSaveTier {
  /** Inclusive lower bound in minor units. */
  minAmountMinor: bigint;
  /** Inclusive upper bound in minor units. null means unbounded (last tier). */
  maxAmountMinor: bigint | null;
  /** Round up to the next multiple of this many minor units. */
  roundUpToMinor: bigint;
  /** Fixed contribution added on top of the round-up, in minor units. */
  fixedContributionMinor: bigint;
  /**
   * Percentage of the ORIGINAL transaction amount added as contribution.
   * Expressed as a rational (num/den). Zero percentage: num = 0n.
   * Uses Money.multiplyRational (banker's rounding, pure bigint).
   */
  percentageNumerator: bigint;
  percentageDenominator: bigint;
}

/** Per-currency Smart Save configuration. Versioned for refund snapshots. */
export interface SmartSaveConfig {
  currency: CurrencyCode;
  /** Transactions with amountMinor strictly below this are excluded (return null). */
  exclusionThresholdMinor: bigint;
  /** Tiers must be non-overlapping and ordered ascending by minAmountMinor. */
  tiers: SmartSaveTier[];
}

// ---------------------------------------------------------------------------
// Pool types
// ---------------------------------------------------------------------------

/** Two-bucket pool state per (user_id, currency). Reconstructable from events. */
export interface SmartSavePool {
  userId: string;
  currency: CurrencyCode;
  /** Sum of all CONFIRMED allocations (bank/cash expenses that cleared). */
  totalCapturedMinor: bigint;
  /** Sum of all CC allocations NOT YET confirmed by payment. Never subtracted from confirmed. */
  totalPendingCcMinor: bigint;
  /** Sum of all released amounts (Release Savings operations). */
  totalReleasedMinor: bigint;
  /** Sum of all reversed amounts (refund compensating events). */
  totalReversedMinor: bigint;
}

/**
 * Current confirmed reservation.
 * confirmed = captured - released - reversed
 * pending CC is tracked separately; never affects confirmed balance.
 */
export function calculateConfirmedReservation(pool: SmartSavePool): bigint {
  return pool.totalCapturedMinor - pool.totalReleasedMinor - pool.totalReversedMinor;
}

// ---------------------------------------------------------------------------
// Allocation types
// ---------------------------------------------------------------------------

export type SmartSaveAllocationStatus =
  | "confirmed"      // bank/cash expense — immediately confirmed
  | "pending_cc"     // CC expense — awaiting user confirmation before confirming
  | "released"       // user released savings
  | "reversed";      // refund compensating event

export interface SmartSaveAllocation {
  id: string;
  userId: string;
  currency: CurrencyCode;
  /** The expense transaction that triggered this allocation. */
  sourceTransactionId: string;
  /** The contribution amount (the virtual reservation). Never touches bank balance. */
  contributionMinor: bigint;
  /**
   * Config snapshot at capture time. Stored for accurate refund recalculation.
   * NOT the live config (which may have changed since capture).
   */
  configSnapshot: SmartSaveConfig;
  status: SmartSaveAllocationStatus;
  capturedAt: Date;
}

// ---------------------------------------------------------------------------
// Calculation engine
// ---------------------------------------------------------------------------

/**
 * Calculate the Smart Save contribution for a given expense amount.
 *
 * Returns null when the amount falls below the exclusion threshold or matches
 * no tier (gap in config). Returns a Money value with the contribution amount.
 *
 * The `amount` parameter is the ABSOLUTE expense value (always positive).
 * Pass the absolute value — sign handling is the caller's responsibility.
 *
 * All arithmetic is pure bigint via Money.multiplyRational (ADR-0002 compliant).
 * No Number(), no Math.round(), no floating-point division.
 */
export function calculateSmartSaveContribution(
  amount: Money,
  config: SmartSaveConfig,
): Money | null {
  const amountMinor = amount.amountMinorUnits;

  if (amountMinor < config.exclusionThresholdMinor) {
    return null;
  }

  const tier = config.tiers.find(
    (t) =>
      amountMinor >= t.minAmountMinor &&
      (t.maxAmountMinor === null || amountMinor <= t.maxAmountMinor),
  );

  if (!tier) {
    return null;
  }

  // Round-up: how many minor units to reach the next multiple of roundUpToMinor.
  const rem = amountMinor % tier.roundUpToMinor;
  const roundUpMinor = rem === 0n ? 0n : tier.roundUpToMinor - rem;

  // Percentage of original amount (banker's rounding via multiplyRational).
  const percentageMinor =
    tier.percentageNumerator === 0n
      ? 0n
      : amount.multiplyRational(tier.percentageNumerator, tier.percentageDenominator)
          .amountMinorUnits;

  const contributionMinor = roundUpMinor + tier.fixedContributionMinor + percentageMinor;
  return Money.fromMinorUnits(contributionMinor, amount.currencyCode);
}

// ---------------------------------------------------------------------------
// INR default config (canonical baseline)
// ---------------------------------------------------------------------------

/**
 * Default Smart Save config for INR.
 * All amounts in paise (1 INR = 100 paise = minor unit).
 *
 * Tier boundaries (minor units):
 *   < 600       → excluded (< ₹6)
 *   600–9999    → Tier 1 (₹6–₹99.99)
 *   10000–99999 → Tier 2 (₹100–₹999.99)
 *   100000–999999 → Tier 3 (₹1,000–₹9,999.99)
 *   1000000+    → Tier 4 (₹10,000+)
 */
export const INR_SMART_SAVE_CONFIG: SmartSaveConfig = {
  currency: "INR",
  exclusionThresholdMinor: 600n, // ₹6
  tiers: [
    {
      minAmountMinor: 600n,       // ₹6
      maxAmountMinor: 9999n,      // ₹99.99
      roundUpToMinor: 1000n,      // next ₹10
      fixedContributionMinor: 1000n, // ₹10
      percentageNumerator: 0n,
      percentageDenominator: 1n,
    },
    {
      minAmountMinor: 10000n,     // ₹100
      maxAmountMinor: 99999n,     // ₹999.99
      roundUpToMinor: 1000n,
      fixedContributionMinor: 2000n, // ₹20
      percentageNumerator: 0n,
      percentageDenominator: 1n,
    },
    {
      minAmountMinor: 100000n,    // ₹1,000
      maxAmountMinor: 999999n,    // ₹9,999.99
      roundUpToMinor: 1000n,
      fixedContributionMinor: 5000n, // ₹50
      percentageNumerator: 1n,
      percentageDenominator: 100n,  // 1%
    },
    {
      minAmountMinor: 1000000n,   // ₹10,000
      maxAmountMinor: null,
      roundUpToMinor: 1000n,
      fixedContributionMinor: 10000n, // ₹100
      percentageNumerator: 1n,
      percentageDenominator: 100n,   // 1%
    },
  ],
};
