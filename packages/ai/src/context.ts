import {
  getSafeToSpend,
  getNetWorth,
  listAccounts,
  listBudgetsWithUsage,
  listCategories,
  listGoals,
  getUpcomingBills,
  getCashFlowOverview,
  getProfile,
  toAiAccountSummariesForContext,
  getCreditCardBillingStatus,
  requireCreditCardAccounting,
  type AuthContext,
} from "@spencare/domain-application";
import {
  lastDayOfMonth,
  redactFinancialSnapshot,
  redactBudgetSummaries,
  redactGoalSummaries,
  redactBillSummaries,
  redactCashFlowSummary,
} from "@spencare/domain-core";
import { resolvePrivacyModePolicy } from "./privacyMode.js";
import type {
  AiFinancialSnapshotRedacted,
  AiBudgetSummaryRedacted,
  AiGoalSummaryRedacted,
  AiBillSummaryRedacted,
  AiCashFlowSummaryRedacted,
} from "@spencare/domain-core";

const CURRENCY = "INR";

function currentPeriodStart(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
}

export interface RecentActivitySummary {
  action: string;
  entityType: string;
  createdAt: string;
}

export interface AiNetWorthRedacted {
  netWorth: { private: true } | { amountMinor: number; currency: string };
  totalAssets: { private: true } | { amountMinor: number; currency: string };
  totalLiabilities: { private: true } | { amountMinor: number; currency: string };
}

export interface AiCreditCardSummary {
  accountId: string;
  accountName: string;
  /** Non-negative debt owed to the issuer. Redacted when privacy mode. */
  outstandingMinor: number | null;
  /** Refund-derived issuer credit, separate from card debt. */
  issuerCreditBalanceMinor: number | null;
  /** Unapplied overpayment available as a cash advance pool. */
  cashAdvancePoolMinor: number | null;
  /** Spending in the current open (unbilled) cycle. Redacted when privacy mode. */
  unbilledMinor: number | null;
  /** Balance from the most recently closed statement. Redacted when privacy mode. */
  statementBalanceMinor: number | null;
  /** Payment status for the current obligation: paid / overdue / pending / none. */
  paymentStatus: string | null;
  /** Day of month the statement closes (two-date model); null in single-date mode. */
  statementCloseDay: number | null;
  /** Date the currently-open cycle's statement will close (ISO). Null if unconfigured. */
  nextStatementCloseDate: string | null;
  /** Date the currently-open cycle's payment is due (ISO). Null if unconfigured. In two-date mode this differs from nextStatementCloseDate. */
  nextDueDate: string | null;
}

export interface AiContext {
  identity: { userId: string; preferredCurrency: string };
  financialSnapshot: AiFinancialSnapshotRedacted;
  /**
   * Phase 28: resolved -- the Net Worth formula was unresolved as of this
   * file's earlier phase (see the removed doc comment on `buildAiContext`
   * below); the Phase 28 override gives an unambiguous formula (assets:
   * Bank+Cash+Investment+projected card-credit assets; liability: projected
   * non-negative card debt).
   * Deliberately a SEPARATE field from `financialSnapshot.safeToSpend` --
   * never merge these two concepts.
   */
  netWorth: AiNetWorthRedacted;
  budgets: AiBudgetSummaryRedacted[];
  goals: AiGoalSummaryRedacted[];
  bills: AiBillSummaryRedacted[];
  cashFlow: AiCashFlowSummaryRedacted;
  /** Explicit ledger semantics prevent Spensa from summing parents and items together. */
  transactionAccounting: {
    parentIsSingleFinancialMovement: true;
    itemizedExpenseCategorySource: "transaction_items";
    legacyExpenseCategorySource: "transactions.category_id";
    linkedRefunds: "reduce_expense_not_income";
  };
  /** Per-card billing summary for Spensa: outstanding, unbilled, statement balance, next due date. */
  creditCards: AiCreditCardSummary[];
  recentActivity: RecentActivitySummary[];
  userPreferences: { privacyModeEnabled: boolean };
  uiContext?: { currentScreen?: string; selectedAccountFilter?: string };
}

/**
 * Builds AiContext fresh, per ai-architecture.md §2 -- never reused stale
 * (system model §18: rebuilt on every sendMessage). Composes ONLY
 * already-existing, unmodified queries (getSafeToSpend, listAccounts,
 * listBudgetsWithUsage, listGoals, getUpcomingBills, getCashFlowOverview,
 * getProfile) -- nothing here recalculates a financial figure Spensa
 * could get wrong; every number traces to the same trusted engine every
 * other surface uses.
 *
 * PRIVACY MODE (Phase 16 locked decision #1, narrow Spensa-side
 * mitigation): every monetary field is redacted via domain-core's pure
 * `redact*` functions BEFORE this function returns -- the caller (the
 * orchestrator) can never accidentally forward a real figure to a
 * provider, because this function never hands one back when
 * `privacy_mode_enabled` is true. This is deliberately NOT a fix to the
 * broader Phase 14 server-side-masking-boundary gap (the underlying
 * queries above still return real `Money` values internally) -- it is a
 * narrow guarantee specific to what crosses the Spensa/provider boundary.
 *
 * `netWorth`: Phase 28 resolves what was previously an open product
 * question (see git history) via `getNetWorth` -- composed independently
 * of `getSafeToSpend`, no shared state, per the override's explicit "these
 * are different concepts" instruction.
 */
export async function buildAiContext(
  ctx: AuthContext,
  uiContext?: AiContext["uiContext"],
  /**
   * The caller's already-resolved Privacy Mode snapshot (orchestrator reads it
   * once per request). When omitted, this function resolves it itself, failing
   * closed: an unreadable profile is never treated as "privacy off".
   */
  privacyModeEnabledOverride?: boolean,
): Promise<AiContext> {
  // NOTE ON THE PROFILE READ BELOW: it is kept deliberately. `getProfile` here
  // also supplies `preferred_currency` (independent authorization/data used for
  // the context itself), and direct callers of buildAiContext have no
  // orchestrator snapshot. Privacy Mode decisions inside this function use
  // ONLY `privacyModeEnabledOverride` when provided -- a second read can never
  // flip the policy for an orchestrator request (regression-tested in
  // orchestrator.test.ts with two different profile values in one request).
  const [profile, safeToSpendResult, netWorthResult, accounts, budgetUsages, categories, goals, upcomingBills] = await Promise.all([
    getProfile(ctx),
    getSafeToSpend(ctx),
    getNetWorth(ctx),
    listAccounts(ctx),
    listBudgetsWithUsage(ctx, currentPeriodStart()),
    listCategories(ctx),
    listGoals(ctx),
    getUpcomingBills(ctx, 5),
  ]);
  const todayIso = new Date().toISOString().slice(0, 10);
  const categoryNameById = new Map(categories.map((c) => [c.id, c.name]));

  const privacyModeEnabled = privacyModeEnabledOverride ?? resolvePrivacyModePolicy(profile).enabled;
  const periodStart = currentPeriodStart();
  const periodEnd = lastDayOfMonth(periodStart);
  const cashFlowTotals = await getCashFlowOverview(ctx, { periodStart, periodEnd });

  const financialSnapshot = redactFinancialSnapshot(
    {
      safeToSpend: {
        state: safeToSpendResult.state,
        amountMinor: Number(safeToSpendResult.amount.amountMinorUnits),
        currency: safeToSpendResult.amount.currencyCode,
        ownedSpendableMinor: Number(safeToSpendResult.ownedSpendableTotal.amountMinorUnits),
        creditAvailableMinor: Number(safeToSpendResult.creditAvailableTotal.amountMinorUnits),
        commitmentReservedMinor: Number(safeToSpendResult.commitmentReservedTotal.amountMinorUnits),
      },
      // Every account type is represented -- credit_card/investment are
      // NEVER excluded (Spensa Spec v1.0 Correction Pass, Conflict-1: the
      // architecture's own illustrative AiContext shape expects them
      // present but non-spendable, not absent). `toAiAccountSummaryInput`
      // is what actually keeps them out of anything spendable -- never a
      // filter here.
      accounts: toAiAccountSummariesForContext(accounts),
    },
    privacyModeEnabled,
  );

  const budgets = redactBudgetSummaries(
    budgetUsages.map((u) => ({
      id: u.id,
      categoryName: categoryNameById.get(u.categoryId) ?? "Category",
      limitMinor: u.limitMinor,
      spentMinor: u.spentMinor,
      currency: CURRENCY,
    })),
    privacyModeEnabled,
  );

  const goalSummaries = redactGoalSummaries(
    goals.map((g) => ({ id: g.id, name: g.name, targetAmountMinor: g.target_amount_minor, savedAmountMinor: g.saved_amount_minor, currency: CURRENCY })),
    privacyModeEnabled,
  );

  const ccAccounts = accounts.filter((a) => a.type === "credit_card" && !a.is_archived);
  const ccBillingResults = await Promise.all(
    ccAccounts.map(async (a) => ({ account: a, billing: await getCreditCardBillingStatus(ctx, a, todayIso) })),
  );
  const creditCards: AiCreditCardSummary[] = ccBillingResults.map(({ account: a, billing }) => {
    const accounting = requireCreditCardAccounting(a);
    return {
      accountId: a.id,
      accountName: a.name,
      outstandingMinor: privacyModeEnabled ? null : accounting.cardDebtMinor,
      issuerCreditBalanceMinor: privacyModeEnabled ? null : accounting.issuerCreditBalanceMinor,
      cashAdvancePoolMinor: privacyModeEnabled ? null : accounting.cashAdvancePoolMinor,
      unbilledMinor: privacyModeEnabled ? null : (billing?.openCycleBalanceMinor ?? 0),
      statementBalanceMinor: privacyModeEnabled ? null : (billing?.statementBalanceMinor ?? 0),
      paymentStatus: billing?.paymentStatus ?? null,
      statementCloseDay: a.statement_close_day ?? null,
      nextStatementCloseDate: billing?.snapshot.openCycle.cycleEnd ?? null,
      nextDueDate: billing?.snapshot.openCycle.dueDate ?? null,
    };
  });
  // CC payment obligations with remaining balance — distinct from recurring bill predictions.
  const ccPaymentItems = ccBillingResults
    .filter(({ billing }) => billing !== null && billing.obligation.remainingMinor > 0)
    .map(({ account: a, billing }) => ({
      id: `cc-payment-${a.id}`,
      merchant: a.name,
      expectedAmountMinor: billing!.obligation.remainingMinor,
      currency: CURRENCY,
      expectedDate: billing!.obligation.dueDate ?? billing!.snapshot.openCycle.dueDate,
      kind: "credit_card_payment" as const,
    }));

  const billSummaries = redactBillSummaries(
    [
      ...upcomingBills.map((p) => ({
        id: p.id,
        merchant: p.bill_definitions.merchant_pattern,
        expectedAmountMinor: p.expected_amount_minor,
        currency: CURRENCY,
        expectedDate: p.expected_date,
        kind: "recurring_bill" as const,
      })),
      ...ccPaymentItems,
    ],
    privacyModeEnabled,
  );

  const cashFlow = redactCashFlowSummary(
    { incomeMinor: cashFlowTotals.incomeMinor, expenseMinor: cashFlowTotals.expenseMinor, netMinor: cashFlowTotals.netMinor, currency: CURRENCY },
    privacyModeEnabled,
  );

  const netWorth: AiNetWorthRedacted = privacyModeEnabled
    ? { netWorth: { private: true }, totalAssets: { private: true }, totalLiabilities: { private: true } }
    : {
        netWorth: { amountMinor: Number(netWorthResult.netWorth.amountMinorUnits), currency: netWorthResult.netWorth.currencyCode },
        totalAssets: { amountMinor: Number(netWorthResult.totalAssets.amountMinorUnits), currency: netWorthResult.totalAssets.currencyCode },
        totalLiabilities: { amountMinor: Number(netWorthResult.totalLiabilities.amountMinorUnits), currency: netWorthResult.totalLiabilities.currencyCode },
      };

  return {
    identity: { userId: ctx.userId, preferredCurrency: profile?.preferred_currency ?? CURRENCY },
    financialSnapshot,
    netWorth,
    budgets,
    goals: goalSummaries,
    bills: billSummaries,
    cashFlow,
    transactionAccounting: {
      parentIsSingleFinancialMovement: true,
      itemizedExpenseCategorySource: "transaction_items",
      legacyExpenseCategorySource: "transactions.category_id",
      linkedRefunds: "reduce_expense_not_income",
    },
    creditCards,
    // recentActivity intentionally starts empty -- no `listRecentAuditEntries`
    // query exists yet (audit_log is select-only for the owner per
    // security-architecture.md §Observability, but no application-layer
    // query wraps it); populating this would mean inventing a new query
    // beyond this phase's locked scope, so it's left honestly empty
    // rather than fabricated.
    recentActivity: [],
    userPreferences: { privacyModeEnabled },
    uiContext,
  };
}
