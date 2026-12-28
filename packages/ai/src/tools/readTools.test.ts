import { describe, expect, it, vi } from "vitest";
import type { AuthContext } from "@spencare/domain-application";

// Prompt 9 (Financial Identity Privacy): the credit-card-detail read tool's
// `accountName` must never carry the "•••• LAST4" suffix `formatAccountDisplayName`
// adds for in-app display -- this tool result flows through orchestrator.ts's
// `serializeForProvider` on every tool call, for every provider (BYOK/managed).

vi.mock("@spencare/domain-application", () => ({
  getSafeToSpend: vi.fn(),
  getDashboardSummary: vi.fn(),
  listAccounts: vi.fn(),
  listTransactions: vi.fn(),
  listGmailDerivedTransactionIds: vi.fn().mockResolvedValue([]),
  getTransaction: vi.fn(),
  getTransactionItems: vi.fn(),
  listTransactionItemSummaries: vi.fn(),
  listBudgetsWithUsage: vi.fn(),
  getBudgetRecommendations: vi.fn(),
  redactBudgetRecommendations: vi.fn(),
  currentBudgetPeriodStart: vi.fn(),
  listCategories: vi.fn(),
  listGoals: vi.fn(),
  getGoal: vi.fn(),
  calculateProgress: vi.fn(),
  listContributions: vi.fn(),
  getUpcomingBills: vi.fn(),
  getCashFlowOverview: vi.fn(),
  toAiAccountSummariesForContext: vi.fn().mockReturnValue([]),
  getGoalContributionPlan: vi.fn(),
  getCreditCardBillingStatus: vi.fn(),
  getAccount: vi.fn(),
  requireCreditCardAccounting: vi.fn(),
}));

const { READ_TOOLS } = await import("./readTools.js");

function makeCtx(): AuthContext {
  return {
    userId: "user-a",
    email: "a@example.com",
    supabase: {} as AuthContext["supabase"],
    serviceRoleSupabase: {} as AuthContext["serviceRoleSupabase"],
  };
}

const creditCardAccount = {
  id: "cc-1",
  type: "credit_card" as const,
  name: "HDFC Regalia",
  institution: "HDFC Bank",
  last4: "9876",
  currency: "INR",
  statement_close_day: 5,
  payment_due_day: 25,
  due_date_relationship: "following_month" as const,
  credit_limit_minor: 5000000,
};

const accounting = {
  cardDebtMinor: 1500000,
  issuerCreditBalanceMinor: 0,
  cashAdvancePoolMinor: 0,
  availableCreditMinor: 3500000,
  utilizationPercent: 30,
};

describe("getCreditCardBillingSummary tool result never includes the last4 suffix", () => {
  it("accountName omits the suffix when no bill due day is configured (no-billing branch)", async () => {
    const mod = await import("@spencare/domain-application");
    vi.mocked(mod.getAccount).mockResolvedValue({ ...creditCardAccount, statement_close_day: null, payment_due_day: null } as never);
    vi.mocked(mod.requireCreditCardAccounting).mockReturnValue(accounting as never);
    vi.mocked(mod.getCreditCardBillingStatus).mockResolvedValue(null as never);

    const tool = READ_TOOLS.find((t) => t.definition.name === "getCreditCardBillingSummary")!;
    const result = (await tool.execute({ ctx: makeCtx(), privacyModeEnabled: false }, { accountId: "cc-1" })) as { accountName: string };

    expect(result.accountName).toBe("HDFC Regalia");
    expect(result.accountName).not.toContain("9876");
    expect(result.accountName).not.toContain("••••");
  });

  it("accountName omits the suffix when billing status is available", async () => {
    const mod = await import("@spencare/domain-application");
    vi.mocked(mod.getAccount).mockResolvedValue(creditCardAccount as never);
    vi.mocked(mod.requireCreditCardAccounting).mockReturnValue(accounting as never);
    vi.mocked(mod.getCreditCardBillingStatus).mockResolvedValue({
      openCycleBalanceMinor: 100000,
      statementBalanceMinor: 1500000,
      paymentStatus: "unpaid",
      obligation: { remainingMinor: 1500000, paidMinor: 0, dueDate: "2026-10-10", status: "unpaid" },
      snapshot: {
        mostRecentClosedCycle: { cycleStart: "2026-09-01", cycleEnd: "2026-09-21", dueDate: "2026-10-10" },
        openCycle: { cycleEnd: "2026-10-21", dueDate: "2026-11-10" },
      },
    } as never);

    const tool = READ_TOOLS.find((t) => t.definition.name === "getCreditCardBillingSummary")!;
    const result = (await tool.execute({ ctx: makeCtx(), privacyModeEnabled: false }, { accountId: "cc-1" })) as { accountName: string };

    expect(result.accountName).toBe("HDFC Regalia");
    expect(result.accountName).not.toContain("9876");
    expect(result.accountName).not.toContain("••••");
  });
});
