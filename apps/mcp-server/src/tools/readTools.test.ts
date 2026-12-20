import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("@spencare/domain-application", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@spencare/domain-application")>();
  return {
    ...actual,
  containsSecret: () => false,
  getSafeToSpend: vi.fn(),
  getDashboardSummary: vi.fn(),
  listAccounts: vi.fn(),
  searchTransactions: vi.fn(),
  listTransactionItemSummaries: vi.fn(async () => []),
  listCategories: vi.fn(),
  listBudgetsWithUsage: vi.fn(),
  getBudgetRecommendations: vi.fn(),
  redactBudgetRecommendations: vi.fn((input) => input),
  currentBudgetPeriodStart: vi.fn(() => "2026-11-01"),
  listGoals: vi.fn(),
  calculateProgress: vi.fn(),
  getUpcomingBills: vi.fn(),
  getCashFlowOverview: vi.fn(),
  getProfile: vi.fn(),
  toAiAccountSummaryInput: vi.fn((a) => a),
  toAiAccountSummariesForContext: vi.fn((accounts) => accounts),
  redactFinancialSnapshot: vi.fn((input) => input),
  redactBudgetSummaries: vi.fn((input) => input),
  redactGoalSummaries: vi.fn((input) => input),
  redactBillSummaries: vi.fn((input) => input),
  redactCashFlowSummary: vi.fn((input) => input),
  logMcpScopeDenial: vi.fn(),
  // Credit card billing
  getCreditCardBillingStatus: vi.fn(),
  getAccount: vi.fn(),
  requireCreditCardAccounting: vi.fn((account) => ({
    cardDebtMinor: account.card_debt_minor,
    issuerCreditBalanceMinor: account.issuer_credit_balance_minor,
    cashAdvancePoolMinor: account.cash_advance_pool_minor,
    availableCreditMinor: account.available_credit_minor,
    utilizationPercent: account.utilization_percent,
  })),
  getAccountBalance: vi.fn(),
  getNetWorth: vi.fn(),
  getProfileForDisplay: vi.fn(),
  getTransaction: vi.fn(),
  getTransactionItems: vi.fn(async () => []),
  getGoal: vi.fn(),
  getGoalContributionPlan: vi.fn(),
  getCashFlowByCategory: vi.fn(),
  compareCashFlowPeriods: vi.fn(),
  getCashFlowTrend: vi.fn(),
  listBillPredictions: vi.fn(),
  listGmailCandidatesQuery: vi.fn(),
  getGmailStatus: vi.fn(),
  listMcpSessions: vi.fn(),
  getSecurityStatus: vi.fn(),
  getOnboardingStatusQuery: vi.fn(),
  listCommitments: vi.fn(),
  listUpcoming: vi.fn(),
  listPlansWithSummaries: vi.fn(),
  getPlanDetail: vi.fn(),
  // CC statement tools (Phase two-date billing)
  listCardStatements: vi.fn(),
  getCreditCardObligation: vi.fn(),
  };
});

function fakeServer() {
  const tools = new Map<string, (input: unknown) => Promise<{ content: { type: "text"; text: string }[]; isError?: boolean }>>();
  return {
    registerTool: (name: string, _config: unknown, callback: (input: unknown) => Promise<{ content: { type: "text"; text: string }[]; isError?: boolean }>) => {
      tools.set(name, callback);
    },
    call: async (name: string, input: unknown = {}) => {
      const cb = tools.get(name);
      if (!cb) throw new Error(`tool ${name} was not registered`);
      const result = await cb(input);
      return { ...result, data: JSON.parse(result.content[0]!.text) };
    },
  };
}

function readCtx(scopes: ("read" | "write")[] = ["read"]) {
  return { userId: "u1", email: "", supabase: {} as never, serviceRoleSupabase: {} as never, mcpSessionId: "s1", mcpClientName: "Claude Desktop", mcpScopes: scopes };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("registerReadTools — scope enforcement", () => {
  it("a read-scoped session can call a read tool successfully", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.getProfile).mockResolvedValue({ privacy_mode_enabled: false } as never);
    vi.mocked(domainApp.getSafeToSpend).mockResolvedValue({ state: "balance_only", amount: { amountMinorUnits: 500000n, currencyCode: "INR" }, ownedSpendableTotal: { amountMinorUnits: 500000n, currencyCode: "INR" }, creditAvailableTotal: { amountMinorUnits: 0n, currencyCode: "INR" }, goalReservedTotal: { amountMinorUnits: 0n, currencyCode: "INR" }, cardPaymentReservedTotal: { amountMinorUnits: 0n, currencyCode: "INR" }, upcomingBillsTotal: { amountMinorUnits: 0n, currencyCode: "INR" }, commitmentReservedTotal: { amountMinorUnits: 0n, currencyCode: "INR" } } as never);

    const { registerReadTools } = await import("./readTools.js");
    const server = fakeServer();
    registerReadTools(server as never, readCtx(["read"]));

    const result = await server.call("getSafeToSpend");
    expect(result.isError).toBeUndefined();
  });

  it("a session with NO scopes at all cannot call a read tool, and the denial is audited", async () => {
    const domainApp = await import("@spencare/domain-application");
    const { registerReadTools } = await import("./readTools.js");
    const server = fakeServer();
    registerReadTools(server as never, readCtx([]));

    const result = await server.call("getSafeToSpend");
    expect(result.isError).toBe(true);
    expect(result.data.code).toBe("INSUFFICIENT_SCOPE");
    expect(vi.mocked(domainApp.logMcpScopeDenial)).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ toolName: "getSafeToSpend", requiredScope: "read" }));
    // The domain query itself must never have been called.
    expect(vi.mocked(domainApp.getSafeToSpend)).not.toHaveBeenCalled();
  });
});

describe("getBudgetRecommendations", () => {
  it("returns the shared deterministic recommendation query through the Privacy Mode boundary", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.getProfile).mockResolvedValue({ privacy_mode_enabled: false } as never);
    vi.mocked(domainApp.getBudgetRecommendations).mockResolvedValue([
      {
        categoryId: "cat-a",
        categoryName: "Dining",
        periodStart: "2026-11-01",
        eligible: true,
        averageSpendMinor: 20_000,
        suggestedLimitMinor: 20_000,
        months: [],
      },
    ] as never);

    const { registerReadTools } = await import("./readTools.js");
    const server = fakeServer();
    registerReadTools(server as never, readCtx(["read"]));
    const result = await server.call("getBudgetRecommendations");

    expect(result.isError).toBeUndefined();
    expect(domainApp.getBudgetRecommendations).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "u1" }),
      "2026-11-01",
    );
    expect(domainApp.redactBudgetRecommendations).toHaveBeenCalledWith(expect.any(Array), false);
  });
});

describe("registerReadTools — Privacy Mode", () => {
  it("redacts the Safe-to-Spend figure when Privacy Mode is enabled", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.getProfile).mockResolvedValue({ privacy_mode_enabled: true } as never);
    vi.mocked(domainApp.getSafeToSpend).mockResolvedValue({ state: "balance_only", amount: { amountMinorUnits: 500000n, currencyCode: "INR" }, ownedSpendableTotal: { amountMinorUnits: 500000n, currencyCode: "INR" }, creditAvailableTotal: { amountMinorUnits: 0n, currencyCode: "INR" }, goalReservedTotal: { amountMinorUnits: 0n, currencyCode: "INR" }, cardPaymentReservedTotal: { amountMinorUnits: 0n, currencyCode: "INR" }, upcomingBillsTotal: { amountMinorUnits: 0n, currencyCode: "INR" }, commitmentReservedTotal: { amountMinorUnits: 0n, currencyCode: "INR" } } as never);
    vi.mocked(domainApp.redactFinancialSnapshot).mockImplementation((input) => ({
      safeToSpend: { state: (input as { safeToSpend: { state: string } }).safeToSpend.state, amount: { private: true } },
      accounts: [],
    }));

    const { registerReadTools } = await import("./readTools.js");
    const server = fakeServer();
    registerReadTools(server as never, readCtx(["read"]));

    const result = await server.call("getSafeToSpend");
    // R1 spec v2.1 §D monotonic path-taint: a descendant of a money field cannot
    // declassify, so the boolean flag under `amount` is masked too. The security
    // guarantee (the 500000 figure never crosses) is asserted below.
    expect(result.data).toEqual({ state: "balance_only", amount: { private: "***" } });
    const serialized = JSON.stringify(result.data);
    expect(serialized).not.toContain("500000");
  });
});

describe("registerReadTools — getCreditCardBillingSummary canonical source (single-date model)", () => {
  function mockBillingStatus() {
    return {
      snapshot: {
        mostRecentClosedCycle: {
          cycleStart: "2026-09-02",
          cycleEnd: "2026-10-02",
          dueDate: "2026-10-02",
        },
        openCycle: {
          cycleStart: "2026-10-02",
          cycleEnd: "2026-11-02",
          dueDate: "2026-11-02",
        },
        nextCycle: {
          cycleStart: "2026-11-02",
          cycleEnd: "2026-12-02",
          dueDate: "2026-12-02",
        },
        daysUntilMostRecentDue: -5,
        daysUntilNextDue: 25,
      },
      statementBalanceMinor: 4183986,
      obligation: { id: "obl-1", accountId: "acct1", statementDate: "2026-10-02", periodStart: "2026-09-02", periodEnd: "2026-10-01", statementBalanceMinor: 4183986, paidMinor: 0, remainingMinor: 4183986, status: "unpaid" as const, dueDate: "2026-10-02" },
      paymentStatus: "due_soon" as const,
    };
  }

  it("returns computed billing status from the canonical domain service, not its own calculation", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.getProfile).mockResolvedValue({ privacy_mode_enabled: false } as never);
    vi.mocked(domainApp.getAccount).mockResolvedValue({
      id: "acct1",
      type: "credit_card",
      name: "IDFC First Millennia",
      currency: "INR",
      statement_close_day: 21,
      payment_due_day: 2,
      credit_limit_minor: 10000000,
      credit_used_minor: -999999,
      card_debt_minor: 4183986,
      issuer_credit_balance_minor: 0,
      cash_advance_pool_minor: 0,
      available_credit_minor: 5816014,
      utilization_percent: 41.84,
    } as never);
    vi.mocked(domainApp.getCreditCardBillingStatus).mockResolvedValue(mockBillingStatus() as never);

    const { registerReadTools } = await import("./readTools.js");
    const server = fakeServer();
    registerReadTools(server as never, readCtx(["read"]));

    const result = await server.call("getCreditCardBillingSummary", { accountId: "acct1" });
    expect(result.isError).toBeUndefined();
    expect(result.data.currentBillDueDate).toBe("2026-10-02");
    expect(result.data.nextBillDueDate).toBe("2026-11-02");
    expect(result.data.currentBillAmountMinor).toBe(4183986);
    expect(result.data.billDueDay).toBe(2);
    expect(result.data.currentOutstandingMinor).toBe(4183986);
    expect(result.data.availableCreditMinor).toBe(10000000 - 4183986);
    expect(result.data.utilizationPercent).toBe(42);
    expect(result.data.paymentStatus).toBe("due_soon");
    // Must call the canonical domain service, not compute dates itself
    expect(vi.mocked(domainApp.getCreditCardBillingStatus)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: "acct1" }),
      expect.any(String),
    );
  });

  it("returns null for non-credit-card account", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.getProfile).mockResolvedValue({ privacy_mode_enabled: false } as never);
    vi.mocked(domainApp.getAccount).mockResolvedValue({ id: "acct2", type: "bank" } as never);

    const { registerReadTools } = await import("./readTools.js");
    const server = fakeServer();
    registerReadTools(server as never, readCtx(["read"]));

    const result = await server.call("getCreditCardBillingSummary", { accountId: "acct2" });
    expect(result.data).toBeNull();
  });

  it("reports no_bill_configured without fabricating dates when the bill due day is not set", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.getProfile).mockResolvedValue({ privacy_mode_enabled: false } as never);
    vi.mocked(domainApp.getAccount).mockResolvedValue({
      id: "acct1", type: "credit_card", name: "New Card", currency: "INR",
      statement_close_day: null, payment_due_day: null, credit_limit_minor: 1000000, credit_used_minor: 0,
      card_debt_minor: 0, issuer_credit_balance_minor: 0, cash_advance_pool_minor: 0,
      available_credit_minor: 1000000, utilization_percent: 0,
    } as never);
    vi.mocked(domainApp.getCreditCardBillingStatus).mockResolvedValue(null);

    const { registerReadTools } = await import("./readTools.js");
    const server = fakeServer();
    registerReadTools(server as never, readCtx(["read"]));

    const result = await server.call("getCreditCardBillingSummary", { accountId: "acct1" });
    expect(result.data.paymentStatus).toBe("no_bill_configured");
    expect(result.data.currentBillAmountMinor).toBeNull();
  });

  it("redacts monetary amounts in privacy mode", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.getProfile).mockResolvedValue({ privacy_mode_enabled: true } as never);
    vi.mocked(domainApp.getAccount).mockResolvedValue({
      id: "acct1", type: "credit_card", name: "IDFC First Millennia",
      currency: "INR", statement_close_day: null, payment_due_day: 2, credit_limit_minor: 10000000, credit_used_minor: 4183986,
      card_debt_minor: 4183986, issuer_credit_balance_minor: 0, cash_advance_pool_minor: 0,
      available_credit_minor: 5816014, utilization_percent: 41.84,
    } as never);
    vi.mocked(domainApp.getCreditCardBillingStatus).mockResolvedValue(mockBillingStatus() as never);

    const { registerReadTools } = await import("./readTools.js");
    const server = fakeServer();
    registerReadTools(server as never, readCtx(["read"]));

    const result = await server.call("getCreditCardBillingSummary", { accountId: "acct1" });
    // Dates must still be shown; amounts must be redacted.
    expect(result.data.currentBillDueDate).toBe("2026-10-02");
    expect(result.data.nextBillDueDate).toBe("2026-11-02");
    expect(result.data.currentBillAmountMinor).toBeNull();
    expect(result.data.currentOutstandingMinor).toBeNull();
    expect(result.data.availableCreditMinor).toBeNull();
    expect(JSON.stringify(result.data)).not.toContain("4183986");
  });
});

describe("registerReadTools — financial Plan read tools (Gate 11)", () => {
  it("getPlans returns a lightweight per-Plan summary sourced entirely from listPlansWithSummaries, labeled with source ACTUAL/USER_DEFINED", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.getProfile).mockResolvedValue({ privacy_mode_enabled: false } as never);
    vi.mocked(domainApp.listPlansWithSummaries).mockResolvedValue([
      {
        plan: { id: "plan-1", name: "Thailand Trip", status: "active", base_currency: "INR", current_budget_minor: 2_000_000 },
        calculations: { actualSpend: { amountMinorUnits: 500000n }, budgetStatus: { overBudget: false }, progress: { percentOfBudgetUsed: 25 } },
      },
    ] as never);

    const { registerReadTools } = await import("./readTools.js");
    const server = fakeServer();
    registerReadTools(server as never, readCtx(["read"]));

    const result = await server.call("getPlans");
    expect(result.isError).toBeUndefined();
    expect(result.data).toEqual([
      {
        id: "plan-1",
        name: "Thailand Trip",
        status: "active",
        currency: "INR",
        currentBudget: { amountMinor: 2_000_000, currency: "INR", source: "USER_DEFINED" },
        actualSpend: { amountMinor: 500000, currency: "INR", source: "ACTUAL" },
        overBudget: false,
        percentOfBudgetUsed: 25,
      },
    ]);
  });

  it("getPlanDetail returns a clean not-found error for a nonexistent or another user's Plan, never leaking which case it is", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.getProfile).mockResolvedValue({ privacy_mode_enabled: false } as never);
    vi.mocked(domainApp.getPlanDetail).mockResolvedValue(null as never);

    const { registerReadTools } = await import("./readTools.js");
    const server = fakeServer();
    registerReadTools(server as never, readCtx(["read"]));

    const result = await server.call("getPlanDetail", { planId: "someone-elses-plan" });
    expect(result.data).toEqual({ error: "Plan not found." });
  });

  it("getPlanDetail labels actual spend ACTUAL, budget USER_DEFINED, and derived aggregates CALCULATED", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.getProfile).mockResolvedValue({ privacy_mode_enabled: false } as never);
    vi.mocked(domainApp.listGoals).mockResolvedValue([] as never);
    vi.mocked(domainApp.listCommitments).mockResolvedValue([] as never);
    vi.mocked(domainApp.listAccounts).mockResolvedValue([] as never);
    vi.mocked(domainApp.getPlanDetail).mockResolvedValue({
      plan: { id: "plan-1", name: "Thailand Trip", status: "active", start_date: null, end_date: null, base_currency: "INR", original_budget_minor: 2_000_000, current_budget_minor: 2_000_000 },
      items: [],
      goalLinks: [],
      commitmentLinks: [],
      accountLinks: [],
      transactions: [],
      calculations: {
        actualSpend: { amountMinorUnits: 500000n },
        plannedSpend: { amountMinorUnits: 0n },
        committedAmount: { amountMinorUnits: 0n },
        upcomingAmount: { amountMinorUnits: 0n },
        budgetStatus: { hasBudget: true, remaining: { amountMinorUnits: 1_500_000n }, overBudget: false },
        variance: { variance: { amountMinorUnits: 500000n } },
        progress: { percentOfBudgetUsed: 25, percentOfPlannedSpent: null },
        excludedTransactions: [],
        excludedItems: [],
      },
    } as never);

    const { registerReadTools } = await import("./readTools.js");
    const server = fakeServer();
    registerReadTools(server as never, readCtx(["read"]));

    const result = await server.call("getPlanDetail", { planId: "plan-1" });
    expect(result.data.actualSpend).toEqual({ amountMinor: 500000, currency: "INR", source: "ACTUAL" });
    expect(result.data.currentBudget).toEqual({ amountMinor: 2_000_000, currency: "INR", source: "USER_DEFINED" });
    expect(result.data.plannedSpend).toEqual({ amountMinor: 0, currency: "INR", source: "CALCULATED" });
    expect(result.data.dataConfidence).toBe("high");
  });

  it("a session with no scope cannot call getPlanDetail", async () => {
    const domainApp = await import("@spencare/domain-application");
    const { registerReadTools } = await import("./readTools.js");
    const server = fakeServer();
    registerReadTools(server as never, readCtx([]));

    const result = await server.call("getPlanDetail", { planId: "plan-1" });
    expect(result.isError).toBe(true);
    expect(result.data.code).toBe("INSUFFICIENT_SCOPE");
    expect(vi.mocked(domainApp.getPlanDetail)).not.toHaveBeenCalled();
  });
});

describe("registerReadTools — getAccounts uses the shared credit-safe mapper", () => {
  it("routes every account through toAiAccountSummariesForContext (which internally calls toAiAccountSummaryInput + filters AI-unsafe types like EPFO)", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.getProfile).mockResolvedValue({ privacy_mode_enabled: false } as never);
    const accounts = [{ id: "a1", type: "bank" }, { id: "a2", type: "credit_card" }];
    vi.mocked(domainApp.listAccounts).mockResolvedValue(accounts as never);

    const { registerReadTools } = await import("./readTools.js");
    const server = fakeServer();
    registerReadTools(server as never, readCtx(["read"]));

    await server.call("getAccounts");
    expect(vi.mocked(domainApp.toAiAccountSummariesForContext)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(domainApp.toAiAccountSummariesForContext).mock.calls[0]![0]).toEqual(accounts);
  });
});

// ── getSafeToSpend serialization completeness ─────────────────────────────────
// Verifies all 11 fields are present and all monetary values are integers
// (never floating-point). This is a regression guard for the serialization
// gap found in the 2026-10-10 audit: goalReservedMinor, budgetRemainingMinor,
// and upcomingBillsMinor were previously absent.
describe("registerReadTools — getSafeToSpend serialization completeness", () => {
  function fullMockResult() {
    return {
      state: "budget_and_goals",
      amount: { amountMinorUnits: 155_654n, currencyCode: "INR" },
      availableBalance: { amountMinorUnits: 2_998_637n, currencyCode: "INR" },
      ownedSpendableTotal: { amountMinorUnits: 2_998_637n, currencyCode: "INR" },
      creditAvailableTotal: { amountMinorUnits: 0n, currencyCode: "INR" },
      goalReservedTotal: { amountMinorUnits: 2_000_000n, currencyCode: "INR" },
      cardPaymentReservedTotal: { amountMinorUnits: 316_940n, currencyCode: "INR" },
      budgetRemaining: { amountMinorUnits: 351_488n, currencyCode: "INR" },
      upcomingBillsTotal: { amountMinorUnits: 0n, currencyCode: "INR" },
      commitmentReservedTotal: { amountMinorUnits: 195_834n, currencyCode: "INR" },
    };
  }

  it("serializes all 11 monetary fields and the Safe-to-Spend figure matches the snapshot", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.getProfile).mockResolvedValue({ privacy_mode_enabled: false } as never);
    vi.mocked(domainApp.getSafeToSpend).mockResolvedValue(fullMockResult() as never);
    // Re-assert identity behaviour in case a prior test's mockImplementation persists through clearAllMocks.
    vi.mocked(domainApp.redactFinancialSnapshot).mockImplementation((input: unknown) => input as never);

    const { registerReadTools } = await import("./readTools.js");
    const server = fakeServer();
    registerReadTools(server as never, readCtx(["read"]));

    const result = await server.call("getSafeToSpend");
    expect(result.isError).toBeUndefined();

    const d = result.data as Record<string, unknown>;

    // All 10 fields must be present.
    expect(d).toHaveProperty("state");
    expect(d).toHaveProperty("amountMinor");
    expect(d).toHaveProperty("currency");
    expect(d).toHaveProperty("ownedSpendableMinor");
    expect(d).toHaveProperty("creditAvailableMinor");
    expect(d).toHaveProperty("goalReservedMinor");
    expect(d).toHaveProperty("cardPaymentReservedMinor");
    expect(d).toHaveProperty("budgetRemainingMinor");
    expect(d).toHaveProperty("upcomingBillsMinor");
    expect(d).toHaveProperty("commitmentReservedMinor");

    // The Safe-to-Spend figure must match the production snapshot.
    expect(d.amountMinor).toBe(155_654);

    // Every monetary field that is not null must be an integer (no fractional paise).
    const monetaryFields = [
      "amountMinor", "ownedSpendableMinor", "creditAvailableMinor",
      "goalReservedMinor", "cardPaymentReservedMinor",
      "upcomingBillsMinor", "commitmentReservedMinor",
    ];
    for (const field of monetaryFields) {
      expect(Number.isInteger(d[field]), `${field} must be an integer`).toBe(true);
    }

    // budgetRemainingMinor is nullable but when present must be an integer.
    if (d.budgetRemainingMinor !== null) {
      expect(Number.isInteger(d.budgetRemainingMinor), "budgetRemainingMinor must be an integer").toBe(true);
    }
  });

  it("budgetRemainingMinor is null when state has no active budget", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.getProfile).mockResolvedValue({ privacy_mode_enabled: false } as never);
    vi.mocked(domainApp.redactFinancialSnapshot).mockImplementation((input: unknown) => input as never);
    vi.mocked(domainApp.getSafeToSpend).mockResolvedValue({
      ...fullMockResult(),
      state: "goals_only",
      budgetRemaining: undefined,
    } as never);

    const { registerReadTools } = await import("./readTools.js");
    const server = fakeServer();
    registerReadTools(server as never, readCtx(["read"]));

    const result = await server.call("getSafeToSpend");
    expect(result.isError).toBeUndefined();
    expect((result.data as Record<string, unknown>).budgetRemainingMinor).toBeNull();
  });
});

// ── CC statement tools (Phase two-date billing) ───────────────────────────────

const fakeObligation = {
  id: "stmt-1",
  accountId: "cc1",
  periodStart: "2026-09-01",
  periodEnd: "2026-09-20",
  statementDate: "2026-09-20",
  dueDate: "2026-10-06",
  statementBalanceMinor: 2000000,
  paidMinor: 0,
  remainingMinor: 2000000,
  status: "unpaid",
};

const fakeCcAccount = {
  id: "cc1", type: "credit_card", name: "IDFC Credit Card", currency: "INR",
  credit_limit_minor: 10000000, card_debt_minor: 0, issuer_credit_balance_minor: 0,
  cash_advance_pool_minor: 0, available_credit_minor: 10000000, utilization_percent: 0,
};

describe("registerReadTools — list_credit_card_statements", () => {
  it("returns statements list for a CC account", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.getProfile).mockResolvedValue({ privacy_mode_enabled: false } as never);
    vi.mocked(domainApp.getAccount).mockResolvedValue(fakeCcAccount as never);
    vi.mocked(domainApp.listCardStatements).mockResolvedValue([fakeObligation] as never);

    const { registerReadTools } = await import("./readTools.js");
    const server = fakeServer();
    registerReadTools(server as never, readCtx(["read"]));

    const result = await server.call("list_credit_card_statements", { accountId: "cc1" });
    expect(result.isError).toBeUndefined();
    expect(result.data.accountId).toBe("cc1");
    expect(result.data.accountName).toBe("IDFC Credit Card");
    expect(result.data.statements).toHaveLength(1);
    expect(result.data.statements[0].id).toBe("stmt-1");
    expect(result.data.statements[0].statementBalanceMinor).toBe(2000000);
    expect(result.data.statements[0].dueDate).toBe("2026-10-06");
  });

  it("returns null for a non-CC account", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.getProfile).mockResolvedValue({ privacy_mode_enabled: false } as never);
    vi.mocked(domainApp.getAccount).mockResolvedValue({ id: "a1", type: "bank", name: "HDFC Bank", currency: "INR" } as never);

    const { registerReadTools } = await import("./readTools.js");
    const server = fakeServer();
    registerReadTools(server as never, readCtx(["read"]));

    const result = await server.call("list_credit_card_statements", { accountId: "a1" });
    expect(result.data).toBeNull();
  });

  it("redacts statementBalanceMinor, paidMinor, remainingMinor under privacy mode", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.getProfile).mockResolvedValue({ privacy_mode_enabled: true } as never);
    vi.mocked(domainApp.getAccount).mockResolvedValue(fakeCcAccount as never);
    vi.mocked(domainApp.listCardStatements).mockResolvedValue([fakeObligation] as never);

    const { registerReadTools } = await import("./readTools.js");
    const server = fakeServer();
    registerReadTools(server as never, readCtx(["read"]));

    const result = await server.call("list_credit_card_statements", { accountId: "cc1" });
    const stmt = result.data.statements[0];
    expect(stmt.statementBalanceMinor).toBeNull();
    expect(stmt.paidMinor).toBeNull();
    expect(stmt.remainingMinor).toBeNull();
    // Non-monetary fields must still be present
    expect(stmt.id).toBe("stmt-1");
    expect(stmt.dueDate).toBe("2026-10-06");
  });

  it("a session with no scope cannot call list_credit_card_statements", async () => {
    const { registerReadTools } = await import("./readTools.js");
    const server = fakeServer();
    registerReadTools(server as never, readCtx([]));

    const result = await server.call("list_credit_card_statements", { accountId: "cc1" });
    expect(result.isError).toBe(true);
    expect(result.data.code).toBe("INSUFFICIENT_SCOPE");
  });
});

describe("registerReadTools — get_credit_card_statement", () => {
  it("returns full statement detail for a known statement ID", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.getProfile).mockResolvedValue({ privacy_mode_enabled: false } as never);
    vi.mocked(domainApp.getCreditCardObligation).mockResolvedValue(fakeObligation as never);
    vi.mocked(domainApp.getAccount).mockResolvedValue(fakeCcAccount as never);

    const { registerReadTools } = await import("./readTools.js");
    const server = fakeServer();
    registerReadTools(server as never, readCtx(["read"]));

    const result = await server.call("get_credit_card_statement", { statementId: "stmt-1" });
    expect(result.isError).toBeUndefined();
    expect(result.data.id).toBe("stmt-1");
    expect(result.data.accountId).toBe("cc1");
    expect(result.data.statementBalanceMinor).toBe(2000000);
    expect(result.data.remainingMinor).toBe(2000000);
    expect(result.data.status).toBe("unpaid");
  });

  it("returns null for an unknown statement ID", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.getProfile).mockResolvedValue({ privacy_mode_enabled: false } as never);
    vi.mocked(domainApp.getCreditCardObligation).mockResolvedValue(null as never);

    const { registerReadTools } = await import("./readTools.js");
    const server = fakeServer();
    registerReadTools(server as never, readCtx(["read"]));

    const result = await server.call("get_credit_card_statement", { statementId: "nonexistent" });
    expect(result.data).toBeNull();
  });

  it("redacts monetary fields under privacy mode", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.getProfile).mockResolvedValue({ privacy_mode_enabled: true } as never);
    vi.mocked(domainApp.getCreditCardObligation).mockResolvedValue(fakeObligation as never);
    vi.mocked(domainApp.getAccount).mockResolvedValue(fakeCcAccount as never);

    const { registerReadTools } = await import("./readTools.js");
    const server = fakeServer();
    registerReadTools(server as never, readCtx(["read"]));

    const result = await server.call("get_credit_card_statement", { statementId: "stmt-1" });
    expect(result.data.statementBalanceMinor).toBeNull();
    expect(result.data.paidMinor).toBeNull();
    expect(result.data.remainingMinor).toBeNull();
    const serialized = JSON.stringify(result.data);
    expect(serialized).not.toContain("2000000");
  });
});

describe("registerReadTools — get_billed_transactions", () => {
  const fakeTx = { id: "tx1", type: "expense", amount_minor: 50000, currency: "INR", merchant: "Swiggy", occurred_at: "2026-09-10T12:00:00Z", category_id: "c1" };

  it("returns transactions within the statement period", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.getProfile).mockResolvedValue({ privacy_mode_enabled: false } as never);
    vi.mocked(domainApp.getCreditCardObligation).mockResolvedValue(fakeObligation as never);
    vi.mocked(domainApp.getAccount).mockResolvedValue(fakeCcAccount as never);
    vi.mocked(domainApp.searchTransactions).mockResolvedValue({ transactions: [fakeTx], hasMore: false } as never);

    const { registerReadTools } = await import("./readTools.js");
    const server = fakeServer();
    registerReadTools(server as never, readCtx(["read"]));

    const result = await server.call("get_billed_transactions", { statementId: "stmt-1" });
    expect(result.isError).toBeUndefined();
    expect(result.data.statementId).toBe("stmt-1");
    expect(result.data.transactions).toHaveLength(1);
    expect(result.data.transactions[0].id).toBe("tx1");
    expect(result.data.transactions[0].amountMinor).toBe(50000);
    // Verify searchTransactions was called with the statement's period boundaries
    expect(vi.mocked(domainApp.searchTransactions)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ accountId: "cc1", occurredFrom: "2026-09-01", occurredTo: "2026-09-20" }),
    );
  });

  it("returns null for an unknown statement ID", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.getProfile).mockResolvedValue({ privacy_mode_enabled: false } as never);
    vi.mocked(domainApp.getCreditCardObligation).mockResolvedValue(null as never);

    const { registerReadTools } = await import("./readTools.js");
    const server = fakeServer();
    registerReadTools(server as never, readCtx(["read"]));

    const result = await server.call("get_billed_transactions", { statementId: "nonexistent" });
    expect(result.data).toBeNull();
  });

  it("redacts transaction amounts under privacy mode", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.getProfile).mockResolvedValue({ privacy_mode_enabled: true } as never);
    vi.mocked(domainApp.getCreditCardObligation).mockResolvedValue(fakeObligation as never);
    vi.mocked(domainApp.getAccount).mockResolvedValue(fakeCcAccount as never);
    vi.mocked(domainApp.searchTransactions).mockResolvedValue({ transactions: [fakeTx], hasMore: false } as never);

    const { registerReadTools } = await import("./readTools.js");
    const server = fakeServer();
    registerReadTools(server as never, readCtx(["read"]));

    const result = await server.call("get_billed_transactions", { statementId: "stmt-1" });
    expect(result.data.transactions[0].amountMinor).toBeNull();
    expect(result.data.transactions[0].merchant).toBe("Swiggy"); // non-monetary, never masked
    const serialized = JSON.stringify(result.data);
    expect(serialized).not.toContain("50000");
  });
});

describe("registerReadTools — get_unbilled_transactions", () => {
  const fakeBilling = {
    openCycleBalanceMinor: 150000,
    statementBalanceMinor: 2000000,
    paymentStatus: "unpaid",
    obligation: { remainingMinor: 2000000, dueDate: "2026-10-06", status: "unpaid" },
    snapshot: { openCycle: { cycleStart: "2026-09-21", cycleEnd: "2026-10-20", dueDate: "2026-11-06" } },
  };
  const fakeTx = { id: "tx2", type: "expense", amount_minor: 30000, currency: "INR", merchant: "Zomato", occurred_at: "2026-09-25T18:00:00Z", category_id: null };

  it("returns open cycle transactions when billing config exists", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.getProfile).mockResolvedValue({ privacy_mode_enabled: false } as never);
    vi.mocked(domainApp.getAccount).mockResolvedValue({ ...fakeCcAccount, statement_close_day: 20, payment_due_day: 6 } as never);
    vi.mocked(domainApp.getCreditCardBillingStatus).mockResolvedValue(fakeBilling as never);
    vi.mocked(domainApp.searchTransactions).mockResolvedValue({ transactions: [fakeTx], hasMore: false } as never);

    const { registerReadTools } = await import("./readTools.js");
    const server = fakeServer();
    registerReadTools(server as never, readCtx(["read"]));

    const result = await server.call("get_unbilled_transactions", { accountId: "cc1" });
    expect(result.isError).toBeUndefined();
    expect(result.data.accountId).toBe("cc1");
    expect(result.data.openCycleBalanceMinor).toBe(150000);
    expect(result.data.transactions).toHaveLength(1);
    expect(result.data.transactions[0].id).toBe("tx2");
  });

  it("returns empty transactions with a note when billing config is missing", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.getProfile).mockResolvedValue({ privacy_mode_enabled: false } as never);
    vi.mocked(domainApp.getAccount).mockResolvedValue({ ...fakeCcAccount, statement_close_day: null, payment_due_day: null } as never);
    vi.mocked(domainApp.getCreditCardBillingStatus).mockResolvedValue(null as never);

    const { registerReadTools } = await import("./readTools.js");
    const server = fakeServer();
    registerReadTools(server as never, readCtx(["read"]));

    const result = await server.call("get_unbilled_transactions", { accountId: "cc1" });
    expect(result.isError).toBeUndefined();
    expect(result.data.transactions).toHaveLength(0);
    expect(typeof result.data.note).toBe("string");
    expect(result.data.note).toContain("not configured");
  });

  it("redacts openCycleBalanceMinor and transaction amounts under privacy mode", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.getProfile).mockResolvedValue({ privacy_mode_enabled: true } as never);
    vi.mocked(domainApp.getAccount).mockResolvedValue({ ...fakeCcAccount, statement_close_day: 20, payment_due_day: 6 } as never);
    vi.mocked(domainApp.getCreditCardBillingStatus).mockResolvedValue(fakeBilling as never);
    vi.mocked(domainApp.searchTransactions).mockResolvedValue({ transactions: [fakeTx], hasMore: false } as never);

    const { registerReadTools } = await import("./readTools.js");
    const server = fakeServer();
    registerReadTools(server as never, readCtx(["read"]));

    const result = await server.call("get_unbilled_transactions", { accountId: "cc1" });
    expect(result.data.openCycleBalanceMinor).toBeNull();
    expect(result.data.transactions[0].amountMinor).toBeNull();
    expect(result.data.transactions[0].merchant).toBe("Zomato"); // non-monetary, never masked
  });

  it("a session with no scope cannot call get_unbilled_transactions", async () => {
    const { registerReadTools } = await import("./readTools.js");
    const server = fakeServer();
    registerReadTools(server as never, readCtx([]));

    const result = await server.call("get_unbilled_transactions", { accountId: "cc1" });
    expect(result.isError).toBe(true);
    expect(result.data.code).toBe("INSUFFICIENT_SCOPE");
  });
});
