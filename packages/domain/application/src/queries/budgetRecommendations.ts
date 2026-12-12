import {
  addMonthsToPeriodStart,
  calculateBudgetRecommendation,
  lastDayOfMonth,
  type BudgetRecommendationCalculation,
  type BudgetRecommendationMonth,
} from "@spencare/domain-core";
import { searchTransactions, type TransactionRow } from "@spencare/domain-infra";
import type { AuthContext } from "../types.js";
import { listCategories } from "./transactions.js";

const HISTORY_MONTHS = 3;
const IST_OFFSET_MS = 330 * 60 * 1000;

export function currentBudgetPeriodStart(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    timeZone: "Asia/Kolkata",
  }).formatToParts(now);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  if (!year || !month) throw new Error("Couldn't determine the current budget month.");
  return `${year}-${month}-01`;
}

export type BudgetRecommendation = BudgetRecommendationCalculation & {
  categoryId: string;
  categoryName: string;
  periodStart: string;
};

export type PrivateBudgetFigure = number | string | { private: true };

export interface AiBudgetRecommendationSummary {
  categoryId: string;
  categoryName: string;
  periodStart: string;
  eligible: boolean;
  reason?: "insufficient_history" | "amount_out_of_range";
  observedMonths: number;
  requiredMonths: 3;
  averageSpendMinor: PrivateBudgetFigure | null;
  suggestedLimitMinor: PrivateBudgetFigure | null;
  months: Array<{
    periodStart: string;
    expenseMinor: PrivateBudgetFigure;
    refundMinor: PrivateBudgetFigure;
    spendMinor: PrivateBudgetFigure;
    hasRecordedActivity: boolean;
  }>;
  currency: "INR";
}

function assertPeriodStart(periodStart: string): void {
  if (!/^\d{4}-(0[1-9]|1[0-2])-01$/.test(periodStart)) {
    throw new Error("Choose a valid month (period must start on the 1st).");
  }
}

function periodStartInIndia(occurredAt: string): string {
  const timestamp = Date.parse(occurredAt);
  if (!Number.isFinite(timestamp)) return "";
  return new Date(timestamp + IST_OFFSET_MS).toISOString().slice(0, 7) + "-01";
}

async function readAllHistory(
  ctx: AuthContext,
  type: "expense" | "refund",
  occurredFrom: string,
  occurredTo: string,
  categoryId?: string,
): Promise<TransactionRow[]> {
  const rows: TransactionRow[] = [];
  let cursor: { occurredAt: string; id: string } | undefined;

  do {
    const result = await searchTransactions(ctx.supabase, ctx.userId, {
      type,
      categoryId,
      occurredFrom,
      occurredTo,
      pageSize: 100,
      cursor,
    });
    rows.push(...result.transactions);
    cursor = result.nextCursor ?? undefined;
  } while (cursor);

  return rows;
}

/**
 * Deterministic budget estimates from the three completed months immediately
 * before the requested budget period. A month without recorded category
 * activity is reported as insufficient history instead of being guessed as
 * zero spend. The same query is used by Spensa, MCP, and proposal creation.
 */
export async function getBudgetRecommendations(
  ctx: AuthContext,
  periodStart = currentBudgetPeriodStart(),
  options: { categoryId?: string } = {},
): Promise<BudgetRecommendation[]> {
  assertPeriodStart(periodStart);
  const categories = await listCategories(ctx);
  const eligibleCategories = categories.filter((category) => !options.categoryId || category.id === options.categoryId);
  if (eligibleCategories.length === 0) return [];

  const monthStarts = [3, 2, 1].map((monthsAgo) => addMonthsToPeriodStart(periodStart, -monthsAgo));
  const occurredFrom = monthStarts[0]!;
  const occurredTo = lastDayOfMonth(monthStarts[monthStarts.length - 1]!);
  const [expenses, refunds] = await Promise.all([
    readAllHistory(ctx, "expense", occurredFrom, occurredTo, options.categoryId),
    readAllHistory(ctx, "refund", occurredFrom, occurredTo, options.categoryId),
  ]);

  const byCategory = new Map<
    string,
    Map<string, { expenseMinor: bigint; refundMinor: bigint; activityCount: number }>
  >();
  for (const category of eligibleCategories) {
    byCategory.set(
      category.id,
      new Map(
        monthStarts.map((monthStart) => [
          monthStart,
          { expenseMinor: 0n, refundMinor: 0n, activityCount: 0 },
        ]),
      ),
    );
  }

  aggregateHistory(expenses, "expenseMinor", byCategory);
  aggregateHistory(refunds, "refundMinor", byCategory);

  return eligibleCategories.map((category) => {
    const monthData = byCategory.get(category.id)!;
    const calculation = calculateBudgetRecommendation(
      monthStarts.map((monthStart) => {
        const month = monthData.get(monthStart)!;
        return {
          periodStart: monthStart,
          expenseMinor: month.expenseMinor,
          refundMinor: month.refundMinor,
          activityCount: month.activityCount,
        };
      }),
    );
    return {
      ...calculation,
      categoryId: category.id,
      categoryName: category.name,
      periodStart,
    };
  });
}

function aggregateHistory(
  transactions: TransactionRow[],
  amountField: "expenseMinor" | "refundMinor",
  byCategory: Map<string, Map<string, { expenseMinor: bigint; refundMinor: bigint; activityCount: number }>>,
): void {
  for (const transaction of transactions) {
    if (!transaction.category_id) continue;
    const monthStart = periodStartInIndia(transaction.occurred_at);
    const month = byCategory.get(transaction.category_id)?.get(monthStart);
    if (!month) continue;
    month[amountField] += BigInt(transaction.amount_minor);
    month.activityCount += 1;
  }
}

/** Applies the shared Privacy Mode boundary before recommendation figures cross into an AI/MCP provider. */
export function redactBudgetRecommendations(
  recommendations: BudgetRecommendation[],
  privacyModeEnabled: boolean,
): AiBudgetRecommendationSummary[] {
  const figure = (amount: number | string): PrivateBudgetFigure =>
    privacyModeEnabled ? { private: true } : amount;

  return recommendations.map((recommendation) => {
    const observedMonths =
      recommendation.eligible ? HISTORY_MONTHS : recommendation.observedMonths;
    const months: BudgetRecommendationMonth[] = recommendation.months;
    return {
      categoryId: recommendation.categoryId,
      categoryName: recommendation.categoryName,
      periodStart: recommendation.periodStart,
      eligible: recommendation.eligible,
      ...(!recommendation.eligible ? { reason: recommendation.reason } : {}),
      observedMonths,
      requiredMonths: HISTORY_MONTHS,
      averageSpendMinor: recommendation.eligible
        ? figure(recommendation.averageSpendMinor)
        : null,
      suggestedLimitMinor: recommendation.eligible
        ? figure(recommendation.suggestedLimitMinor)
        : null,
      months: months.map((month) => ({
        periodStart: month.periodStart,
        expenseMinor: figure(month.expenseMinor),
        refundMinor: figure(month.refundMinor),
        spendMinor: figure(month.spendMinor),
        hasRecordedActivity: month.activityCount > 0,
      })),
      currency: "INR",
    };
  });
}

