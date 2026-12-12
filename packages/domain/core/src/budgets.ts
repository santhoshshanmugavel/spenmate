import { Money } from "./Money.js";

/**
 * Pure budget-status calculation (api-architecture.md §11's
 * `calculateBudgetStatus`) -- zero I/O, no Supabase, no React, matching
 * every other pure predicate in this package (Money, the Account-engine
 * predicates referenced in api-architecture.md §10).
 *
 * THRESHOLDS: no document (system-model.md, api-architecture.md,
 * financial-data-validation.md, design-tokens.md) specifies exact
 * green/amber/red percentages -- confirmed by direct search during Phase 9
 * reconnaissance. The only firmly evidenced boundary is >100% = exceeded
 * (SP-166's sample data: 124% renders red/"exceeded"; 78% and 89% both
 * render amber/"near-limit"; 40%/30%/0% render green/"under"). The 70%
 * green/amber cutover below is a documented RECOMMENDATION filling the gap
 * between the observed 40% (green) and 78% (amber) data points, not a
 * sourced value -- kept in this one named location, per the explicit
 * instruction not to scatter the number through components, so a future
 * correction (if a stronger source turns up) is a one-line change.
 */

export const BUDGET_STATUS_THRESHOLDS = {
  /** Below this percentage: "under" (green). RECOMMENDED, not sourced. */
  nearLimitPercent: 70,
  /** At or above this percentage: "exceeded" (red). OBSERVED (SP-166: 124%→exceeded, 89%→near-limit). */
  exceededPercent: 100,
} as const;

export type BudgetStatus = "under" | "near_limit" | "exceeded";

export interface BudgetUsage {
  limitMinor: number;
  spentMinor: number;
  remainingMinor: number;
  percentUsed: number;
  status: BudgetStatus;
}
export interface BudgetRecommendationMonthInput {
  periodStart: string;
  expenseMinor: number | bigint;
  refundMinor: number | bigint;
  activityCount: number;
}

export interface BudgetRecommendationMonth {
  periodStart: string;
  expenseMinor: number | string;
  refundMinor: number | string;
  spendMinor: number | string;
  activityCount: number;
}

export type BudgetRecommendationCalculation =
  | {
      eligible: true;
      averageSpendMinor: number;
      suggestedLimitMinor: number;
      months: BudgetRecommendationMonth[];
    }
  | {
      eligible: false;
      reason: "insufficient_history" | "amount_out_of_range";
      observedMonths: number;
      months: BudgetRecommendationMonth[];
    };

/**
 * Calculates a conservative, auditable monthly budget suggestion from
 * exactly three completed months of recorded category activity. Each
 * month's spend is eligible expenses less linked refunds, floored at zero;
 * transfers and ordinary income are excluded by the repository query.
 *
 * No discretionary buffer is added: the suggested limit is the ceiling of
 * the three-month average in minor units. A month with no recorded activity
 * is treated as missing data, not as zero spending, so the function refuses
 * to manufacture a recommendation from incomplete history.
 */
export function calculateBudgetRecommendation(
  inputMonths: BudgetRecommendationMonthInput[],
): BudgetRecommendationCalculation {
  const months = inputMonths.map((month) => {
    const expenses =
      typeof month.expenseMinor === "bigint"
        ? Money.fromMinorUnits(month.expenseMinor, "INR")
        : Money.fromNumber(month.expenseMinor, "INR");
    const refunds =
      typeof month.refundMinor === "bigint"
        ? Money.fromMinorUnits(month.refundMinor, "INR")
        : Money.fromNumber(month.refundMinor, "INR");
    const net = expenses.subtract(refunds);
    const spend = net.compareTo(Money.zero("INR")) > 0 ? net : Money.zero("INR");
    return {
      periodStart: month.periodStart,
      expenseMinor: expenses.amountMinorUnits,
      refundMinor: refunds.amountMinorUnits,
      spendMinor: spend.amountMinorUnits,
      activityCount: month.activityCount,
    };
  });
  const observedMonths = months.filter((month) => month.activityCount > 0).length;

  if (months.length !== 3 || observedMonths !== 3) {
    return { eligible: false, reason: "insufficient_history", observedMonths, months: serializeRecommendationMonths(months) };
  }

  const totalSpendMinor = months.reduce((sum, month) => sum + month.spendMinor, 0n);
  const averageSpendMinor = (totalSpendMinor + 2n) / 3n;
  if (averageSpendMinor > 1_000_000_000_000n) {
    return { eligible: false, reason: "amount_out_of_range", observedMonths, months: serializeRecommendationMonths(months) };
  }

  const averageAsNumber = Number(averageSpendMinor);
  return {
    eligible: true,
    averageSpendMinor: averageAsNumber,
    suggestedLimitMinor: averageAsNumber,
    months: serializeRecommendationMonths(months),
  };
}

function serializeRecommendationMonths(
  months: Array<Omit<BudgetRecommendationMonth, "expenseMinor" | "refundMinor" | "spendMinor"> & {
    expenseMinor: bigint;
    refundMinor: bigint;
    spendMinor: bigint;
  }>,
): BudgetRecommendationMonth[] {
  return months.map((month) => ({
    periodStart: month.periodStart,
    expenseMinor: serializeMinorUnits(month.expenseMinor),
    refundMinor: serializeMinorUnits(month.refundMinor),
    spendMinor: serializeMinorUnits(month.spendMinor),
    activityCount: month.activityCount,
  }));
}

function serializeMinorUnits(minor: bigint): number | string {
  const asNumber = Number(minor);
  return Number.isSafeInteger(asNumber) ? asNumber : minor.toString();
}

/**
 * `spentMinor` is always the caller-supplied, already-derived sum of
 * expense transactions for this category+period (database-architecture.md
 * §6: "computed on demand from `transactions`... no materialized column").
 * This function performs no aggregation itself -- it only turns
 * (limit, spent) into the display-ready shape, so the arithmetic is
 * exercised by a pure unit test independent of any database round trip.
 */
/**
 * MVP monthly periods only (database-architecture.md: "first of month,
 * MVP monthly only"). `periodEnd` is a derived fact of `periodStart`, not
 * an independent input -- computed here rather than accepted from the
 * client, so the two columns can never disagree.
 */
export function lastDayOfMonth(periodStartIso: string): string {
  const parts = periodStartIso.split("-");
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  // Day 0 of the *next* month is the last day of *this* month.
  const last = new Date(Date.UTC(year, month, 0));
  return last.toISOString().slice(0, 10);
}

/**
 * Phase 26 -- pure month arithmetic for "apply to upcoming months," same
 * spirit as `lastDayOfMonth` above (always the 1st of a month in, always
 * the 1st of a month out, zero I/O). `monthsAhead` may be 0 (returns
 * `periodStartIso` itself unchanged).
 */
export function addMonthsToPeriodStart(periodStartIso: string, monthsAhead: number): string {
  const parts = periodStartIso.split("-");
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const d = new Date(Date.UTC(year, month - 1 + monthsAhead, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

export function calculateBudgetUsage(limitMinor: number, spentMinor: number): BudgetUsage {
  const remainingMinor = limitMinor - spentMinor;
  // A zero-limit budget has no meaningful percentage; treat any spend
  // against it as immediately exceeded (100%+) rather than dividing by
  // zero, since limitMinor >= 0 is the only DB constraint (a category can
  // legitimately have no allowance yet).
  const percentUsed = limitMinor === 0 ? (spentMinor > 0 ? 100 : 0) : (spentMinor / limitMinor) * 100;
  const status: BudgetStatus =
    percentUsed >= BUDGET_STATUS_THRESHOLDS.exceededPercent
      ? "exceeded"
      : percentUsed >= BUDGET_STATUS_THRESHOLDS.nearLimitPercent
        ? "near_limit"
        : "under";
  return { limitMinor, spentMinor, remainingMinor, percentUsed, status };
}
