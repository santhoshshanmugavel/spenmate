import { lastDayOfMonth, billingConfigFromAccount, calculateCreditCardBillCycle, formatAccountDisplayName } from "@spencare/domain-core";
import type { AuthContext } from "../types.js";
import { getSafeToSpend } from "./safeToSpend.js";
import { listAccounts, requireCreditCardAccounting } from "./accounts.js";
import { listGoals } from "./goals.js";
import { getUpcomingBills } from "./cashFlow.js";
import { getCashFlowOverview } from "./cashFlow.js";
import { getNetWorth } from "./netWorth.js";
import { getCreditCardBillingStatus } from "../services/creditCardPayment.js";
import { listCreditRelationships } from "../commands/creditRelationships.js";
import { summarizeCreditLimits, utilizationPercent } from "./creditFacility.js";
import type { SafeToSpendResult, NetWorthResult } from "@spencare/domain-core";
import type { AccountRow, GoalRow, BillPredictionWithDefinition } from "@spencare/domain-infra";
import type { CashFlowTotals } from "@spencare/domain-core";

function currentPeriodStart(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
}

/** Per-card summary exposed by the dashboard for credit card metrics. */
export interface DashboardCreditCardMetric {
  accountId: string;
  accountName: string;
  currency: string;
  /** Non-negative card debt owed to the issuer. */
  outstandingMinor: number;
  issuerCreditBalanceMinor: number;
  cashAdvancePoolMinor: number;
  availableCreditMinor: number;
  utilizationPercent: number;
  /** Spending in the currently-open (unbilled) cycle. */
  unbilledMinor: number;
  /** Bill amount for the most recently closed cycle (0 if none). */
  statementBalanceMinor: number;
  /** Remaining unpaid on the current statement (0 if paid or no statement). */
  remainingMinor: number;
  /** Obligation payment status (null if no billing day configured). */
  paymentStatus: string | null;
  /** Next bill due date from the open cycle (null if unconfigured). */
  nextDueDate: string | null;
}

export interface DashboardCreditMetrics {
  cards: DashboardCreditCardMetric[];
  /** Sum of projected non-negative card debt across non-archived cards. */
  totalOutstandingMinor: number;
  totalLimitMinor: number;
  utilizationPercent: number;
  /** Sum of unbilledMinor across all CC accounts. */
  totalUnbilledMinor: number;
  /** Sum of remaining unpaid on the current statement across all CC accounts. */
  totalRemainingMinor: number;
  /** Earliest next due date across all CC accounts, or null if none. */
  nextDueDateIso: string | null;
}

export interface DashboardSummary {
  safeToSpend: SafeToSpendResult;
  accounts: AccountRow[];
  goals: GoalRow[];
  upcomingBills: BillPredictionWithDefinition[];
  cashFlow: CashFlowTotals;
  /**
   * Phase 28: previously omitted (see git history on this file) because
   * the Net Worth formula was unresolved and no `getNetWorth` query
   * existed. The Phase 28 PRODUCT DECISION OVERRIDE resolved the formula
    * (assets: Bank+Cash+Investment+card credits/prepayments; liability:
    * projected non-negative card debt) -- `getNetWorth` composes it independently of
   * `getSafeToSpend`, no shared state between the two.
   */
  netWorth: NetWorthResult;
  /** Credit card billing metrics: per-card outstanding, unbilled, statements, and due dates. */
  creditMetrics: DashboardCreditMetrics;
}

/**
 * `getDashboardSummary` (domain-architecture.md §10). Deliberately NOT
 * built in Phase 14 (its own narrow-scope UI never needed it -- see that
 * phase's own report) -- Phase 16's Spensa read-tool list is the first
 * real consumer, so it is built now, composing the exact same
 * already-existing queries every other surface uses.
 */
export async function getDashboardSummary(ctx: AuthContext): Promise<DashboardSummary> {
  const periodStart = currentPeriodStart();
  const periodEnd = lastDayOfMonth(periodStart);
  const [safeToSpend, accounts, goals, upcomingBills, cashFlow, netWorth] = await Promise.all([
    getSafeToSpend(ctx),
    listAccounts(ctx),
    listGoals(ctx),
    getUpcomingBills(ctx, 5),
    getCashFlowOverview(ctx, { periodStart, periodEnd }),
    getNetWorth(ctx),
  ]);

  const todayIso = new Date().toISOString().slice(0, 10);
  const ccAccounts = accounts.filter((a) => a.type === "credit_card" && !a.is_archived);
  const relationships = await listCreditRelationships(ctx);
  const relationshipLimitById = Object.fromEntries(relationships.map((r) => [r.id, r.creditLimitMinor]));
  const cardMetrics = await (async (): Promise<DashboardCreditMetrics> => {
    const cards = await Promise.all(
      ccAccounts.map(async (a): Promise<DashboardCreditCardMetric> => {
        const billing = await getCreditCardBillingStatus(ctx, a, todayIso);
        const config = billingConfigFromAccount(a);
        const nextDueDate = config
          ? calculateCreditCardBillCycle(todayIso, config).openCycle.dueDate
          : null;
        const accounting = requireCreditCardAccounting(a);
        return {
          accountId: a.id,
          accountName: formatAccountDisplayName(a),
          currency: a.currency,
          outstandingMinor: accounting.cardDebtMinor,
          issuerCreditBalanceMinor: accounting.issuerCreditBalanceMinor,
          cashAdvancePoolMinor: accounting.cashAdvancePoolMinor,
          availableCreditMinor: accounting.availableCreditMinor,
          utilizationPercent: accounting.utilizationPercent,
          unbilledMinor: billing?.openCycleBalanceMinor ?? 0,
          statementBalanceMinor: billing?.statementBalanceMinor ?? 0,
          remainingMinor: billing?.obligation.remainingMinor ?? 0,
          paymentStatus: billing?.paymentStatus ?? null,
          nextDueDate,
        };
      }),
    );
    const dueDates = cards.map((c) => c.nextDueDate).filter((d): d is string => d !== null);
    // One shared limit per relationship, counted exactly once; standalone
    // limits from non-member cards. Member-card limits are never added.
    const limitSummary = summarizeCreditLimits(ccAccounts, relationshipLimitById);
    const totalOutstandingMinor = cards.reduce((s, c) => s + c.outstandingMinor, 0);
    return {
      cards,
      totalOutstandingMinor,
      totalLimitMinor: limitSummary.totalLimitMinor,
      utilizationPercent: utilizationPercent(totalOutstandingMinor, limitSummary.totalLimitMinor),
      totalUnbilledMinor: cards.reduce((s, c) => s + c.unbilledMinor, 0),
      totalRemainingMinor: cards.reduce((s, c) => s + c.remainingMinor, 0),
      nextDueDateIso: dueDates.length > 0 ? (dueDates.sort()[0] ?? null) : null,
    };
  })();

  return { safeToSpend, accounts, goals, upcomingBills, cashFlow, netWorth, creditMetrics: cardMetrics };
}
