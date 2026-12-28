import { describe, expect, it, vi } from "vitest";
import { Money } from "@spencare/domain-core";

vi.mock("@spencare/domain-application", async (importOriginal) => {
  // toAiAccountSummaryInput is a real, pure, dependency-free mapping
  // function (Phase 18 relocation) -- kept real here rather than mocked,
  // since several tests below assert on its actual credit-safe output
  // shape.
  const actual = await importOriginal<typeof import("@spencare/domain-application")>();
  return {
    getSafeToSpend: vi.fn(),
    getNetWorth: vi.fn(),
    listAccounts: vi.fn(),
    listBudgetsWithUsage: vi.fn(),
    listCategories: vi.fn(),
    listGoals: vi.fn(),
    getUpcomingBills: vi.fn(),
    getCashFlowOverview: vi.fn(),
    getProfile: vi.fn(),
    getCreditCardBillingStatus: vi.fn().mockResolvedValue(null),
    requireCreditCardAccounting: actual.requireCreditCardAccounting,
    toAiAccountSummaryInput: actual.toAiAccountSummaryInput,
    toAiAccountSummariesForContext: actual.toAiAccountSummariesForContext,
  };
});

const ctx = { userId: "u1", email: "a@b.com", supabase: {} as never, serviceRoleSupabase: {} as never };

async function setupMocks(privacyModeEnabled: boolean) {
  const mod = await import("@spencare/domain-application");
  vi.mocked(mod.getProfile).mockResolvedValue({ privacy_mode_enabled: privacyModeEnabled, preferred_currency: "INR" } as never);
  vi.mocked(mod.getSafeToSpend).mockResolvedValue({
    state: "balance_only",
    amount: Money.fromMinorUnits(500000n, "INR"),
    availableBalance: Money.fromMinorUnits(500000n, "INR"),
    goalReservedTotal: Money.zero("INR"),
    cardPaymentReservedTotal: Money.zero("INR"),
    upcomingBillsTotal: Money.zero("INR"),
    commitmentReservedTotal: Money.zero("INR"),
    ownedSpendableTotal: Money.fromMinorUnits(500000n, "INR"),
    creditAvailableTotal: Money.zero("INR"),
  } as never);
  vi.mocked(mod.getNetWorth).mockResolvedValue({
    netWorth: Money.fromMinorUnits(1500000n, "INR"),
    totalAssets: Money.fromMinorUnits(1500000n, "INR"),
    totalLiabilities: Money.zero("INR"),
  } as never);
  vi.mocked(mod.listAccounts).mockResolvedValue([
    { id: "a1", user_id: "u1", type: "bank", name: "HDFC Bank", currency: "INR", balance_minor: 1000000, credit_limit_minor: null, credit_used_minor: null, market_value_minor: null, is_archived: false, created_at: "", updated_at: "" },
    {
      id: "cc1", user_id: "u1", type: "credit_card", name: "HDFC Credit Card", currency: "INR",
      balance_minor: 0, credit_limit_minor: 10000000, credit_used_minor: 3000000,
      card_debt_minor: 3000000, issuer_credit_balance_minor: 0, cash_advance_pool_minor: 0,
      available_credit_minor: 7000000, utilization_percent: 30,
      market_value_minor: null, is_archived: false, created_at: "", updated_at: "",
    },
  ] as never);
  vi.mocked(mod.listBudgetsWithUsage).mockResolvedValue([
    { id: "b1", categoryId: "c1", periodStart: "2026-08-01", periodEnd: "2026-08-31", limitMinor: 600000, spentMinor: 470000, remainingMinor: 130000, percentUsed: 78.3, status: "near_limit" },
  ] as never);
  vi.mocked(mod.listCategories).mockResolvedValue([{ id: "c1", user_id: null, name: "Dining", icon: null, is_system: true }] as never);
  vi.mocked(mod.listGoals).mockResolvedValue([
    { id: "g1", user_id: "u1", name: "Emergency Fund", target_amount_minor: 1000000, target_date: null, funding_account_id: "a1", saved_amount_minor: 250000, status: "active", image_url: null, created_at: "", updated_at: "", completed_at: null, archived_at: null },
  ] as never);
  vi.mocked(mod.getUpcomingBills).mockResolvedValue([
    { id: "p1", bill_definition_id: "bd1", user_id: "u1", expected_date: "2026-09-15", expected_amount_minor: 49900, status: "open", matched_transaction_id: null, matched_at: null, created_at: "", updated_at: "", bill_definitions: { merchant_pattern: "Netflix", category_id: null, recurrence_interval: "monthly" }, matched_transaction: null },
  ] as never);
  vi.mocked(mod.getCashFlowOverview).mockResolvedValue({ incomeMinor: 5000000, expenseMinor: 4397200, netMinor: 602800 } as never);
  return mod;
}

describe("buildAiContext — Privacy Mode OFF", () => {
  it("returns real financial figures", async () => {
    await setupMocks(false);
    const { buildAiContext } = await import("./context.js");
    const context = await buildAiContext(ctx);
    expect(context.financialSnapshot.safeToSpend.amount).toEqual({ amountMinor: 500000, currency: "INR" });
    const bankAccount = context.financialSnapshot.accounts[0]!;
    expect(bankAccount.spendable).toBe(true);
    if (bankAccount.spendable) expect(bankAccount.balance).toEqual({ amountMinor: 1000000, currency: "INR" });
    expect(context.budgets[0]!.limit).toEqual({ amountMinor: 600000, currency: "INR" });
    expect(context.userPreferences.privacyModeEnabled).toBe(false);
  });
});

describe("buildAiContext — credit_card accounts (Spensa Spec v1.0 correction, Conflict-1)", () => {
  it("includes credit_card accounts in the context, marked non-spendable, never using balance_minor", async () => {
    await setupMocks(false);
    const { buildAiContext } = await import("./context.js");
    const context = await buildAiContext(ctx);
    const creditAccount = context.financialSnapshot.accounts.find((a) => a.type === "credit_card");
    expect(creditAccount).toBeDefined();
    expect(creditAccount!.spendable).toBe(false);
    if (creditAccount!.type === "credit_card") {
      expect(creditAccount!.creditLimit).toEqual({ amountMinor: 10000000, currency: "INR" });
      expect(creditAccount!.creditUsed).toEqual({ amountMinor: 3000000, currency: "INR" });
      expect(creditAccount!.availableCredit).toEqual({ amountMinor: 7000000, currency: "INR" });
      expect(creditAccount!.creditUtilization).toBe(0.3);
    }
  });

  it("redacts every credit figure under Privacy Mode, same as every other monetary field", async () => {
    await setupMocks(true);
    const { buildAiContext } = await import("./context.js");
    const context = await buildAiContext(ctx);
    const creditAccount = context.financialSnapshot.accounts.find((a) => a.type === "credit_card");
    expect(creditAccount).toBeDefined();
    if (creditAccount!.type === "credit_card") {
      expect(creditAccount!.creditLimit).toEqual({ private: true });
      expect(creditAccount!.creditUsed).toEqual({ private: true });
      expect(creditAccount!.availableCredit).toEqual({ private: true });
      expect(creditAccount!.creditUtilization).toEqual({ private: true });
    }
    const serialized = JSON.stringify(context);
    expect(serialized).not.toContain("10000000");
    expect(serialized).not.toContain("3000000");
  });
});

describe("buildAiContext — Privacy Mode ON (the critical security guarantee)", () => {
  it("the serialized AiContext contains NO real monetary figure anywhere", async () => {
    await setupMocks(true);
    const { buildAiContext } = await import("./context.js");
    const context = await buildAiContext(ctx);
    const serialized = JSON.stringify(context);

    // Every real amountMinor seeded above must be absent from the
    // provider-bound context when Privacy Mode is on.
    expect(serialized).not.toMatch(/500000/); // Safe-to-Spend
    expect(serialized).not.toMatch(/1000000/); // account balance / goal target (both happen to be this value -- still must never appear)
    expect(serialized).not.toMatch(/600000|470000/); // budget limit/spent
    expect(serialized).not.toMatch(/250000/); // goal saved
    expect(serialized).not.toMatch(/49900/); // bill amount
    expect(serialized).not.toMatch(/5000000|4397200|602800/); // cash flow totals
    expect(serialized).not.toMatch(/10000000|3000000/); // credit limit/used (7000000 available happens to be checked in the dedicated credit describe block below)

    expect(context.financialSnapshot.safeToSpend.amount).toEqual({ private: true });
    expect(context.budgets[0]!.limit).toEqual({ private: true });
    expect(context.goals[0]!.targetAmount).toEqual({ private: true });
    expect(context.bills[0]!.expectedAmount).toEqual({ private: true });
    expect(context.cashFlow.income).toEqual({ private: true });
  });

  it("still exposes non-monetary state (account name, merchant, category, state) -- masks amounts, not activity", async () => {
    await setupMocks(true);
    const { buildAiContext } = await import("./context.js");
    const context = await buildAiContext(ctx);
    expect(context.financialSnapshot.accounts[0]!.name).toBe("HDFC Bank");
    expect(context.bills[0]!.merchant).toBe("Netflix");
    expect(context.goals[0]!.name).toBe("Emergency Fund");
  });

  it("Phase 28: masks netWorth under Privacy Mode the same as every other monetary field, never a side channel", async () => {
    await setupMocks(true);
    const { buildAiContext } = await import("./context.js");
    const context = await buildAiContext(ctx);
    expect(context.netWorth.netWorth).toEqual({ private: true });
    expect(context.netWorth.totalAssets).toEqual({ private: true });
    expect(context.netWorth.totalLiabilities).toEqual({ private: true });
  });
});

describe("buildAiContext — Phase 28: Net Worth (separate concept from Safe-to-Spend)", () => {
  it("exposes real Net Worth figures when Privacy Mode is off, independent of the safeToSpend figure", async () => {
    await setupMocks(false);
    const { buildAiContext } = await import("./context.js");
    const context = await buildAiContext(ctx);
    expect(context.netWorth.netWorth).toEqual({ amountMinor: 1500000, currency: "INR" });
    expect(context.netWorth.totalLiabilities).toEqual({ amountMinor: 0, currency: "INR" });
  });
});

// ── CC payment items in bills (two-date billing, Phase 6) ────────────────────

function fakeBilling(remainingMinor: number, status = "unpaid", dueDate: string | null = "2026-10-06") {
  return {
    openCycleBalanceMinor: 150000,
    statementBalanceMinor: 2000000,
    paymentStatus: status,
    obligation: { remainingMinor, dueDate, status },
    snapshot: { openCycle: { cycleStart: "2026-09-21", cycleEnd: "2026-10-20", dueDate: "2026-11-06" } },
  };
}

describe("buildAiContext — CC payment items in bills", () => {
  it("unpaid CC obligation appears in bills with kind credit_card_payment", async () => {
    const mod = await setupMocks(false);
    vi.mocked(mod.getCreditCardBillingStatus).mockResolvedValue(fakeBilling(2000000) as never);

    const { buildAiContext } = await import("./context.js");
    const context = await buildAiContext(ctx);

    const ccBill = context.bills.find((b) => b.id === "cc-payment-cc1");
    expect(ccBill).toBeDefined();
    expect(ccBill!.kind).toBe("credit_card_payment");
    expect(ccBill!.merchant).toBe("HDFC Credit Card");
    expect(ccBill!.expectedDate).toBe("2026-10-06");
  });

  it("unpaid obligation uses obligation.remainingMinor as the bill amount, not statementBalanceMinor", async () => {
    const mod = await setupMocks(false);
    // Statement balance 2000000, but partially paid — only 500000 remaining
    vi.mocked(mod.getCreditCardBillingStatus).mockResolvedValue(fakeBilling(500000) as never);

    const { buildAiContext } = await import("./context.js");
    const context = await buildAiContext(ctx);

    const ccBill = context.bills.find((b) => b.id === "cc-payment-cc1");
    expect(ccBill).toBeDefined();
    expect(ccBill!.expectedAmount).toEqual({ amountMinor: 500000, currency: "INR" });
  });

  it("paid CC obligation (remainingMinor === 0) is NOT in bills", async () => {
    const mod = await setupMocks(false);
    vi.mocked(mod.getCreditCardBillingStatus).mockResolvedValue(fakeBilling(0, "paid") as never);

    const { buildAiContext } = await import("./context.js");
    const context = await buildAiContext(ctx);

    expect(context.bills.find((b) => b.id === "cc-payment-cc1")).toBeUndefined();
  });

  it("overdue CC obligation (remainingMinor > 0, status overdue) IS in bills", async () => {
    const mod = await setupMocks(false);
    vi.mocked(mod.getCreditCardBillingStatus).mockResolvedValue(fakeBilling(2000000, "overdue") as never);

    const { buildAiContext } = await import("./context.js");
    const context = await buildAiContext(ctx);

    const ccBill = context.bills.find((b) => b.id === "cc-payment-cc1");
    expect(ccBill).toBeDefined();
    expect(ccBill!.kind).toBe("credit_card_payment");
  });

  it("when dueDate is null, falls back to snapshot.openCycle.dueDate", async () => {
    const mod = await setupMocks(false);
    vi.mocked(mod.getCreditCardBillingStatus).mockResolvedValue(fakeBilling(2000000, "unpaid", null) as never);

    const { buildAiContext } = await import("./context.js");
    const context = await buildAiContext(ctx);

    const ccBill = context.bills.find((b) => b.id === "cc-payment-cc1");
    expect(ccBill).toBeDefined();
    expect(ccBill!.expectedDate).toBe("2026-11-06"); // snapshot.openCycle.dueDate
  });

  it("recurring bills still appear with kind recurring_bill alongside CC payment items", async () => {
    const mod = await setupMocks(false);
    vi.mocked(mod.getCreditCardBillingStatus).mockResolvedValue(fakeBilling(2000000) as never);

    const { buildAiContext } = await import("./context.js");
    const context = await buildAiContext(ctx);

    const recurringBill = context.bills.find((b) => b.id === "p1");
    expect(recurringBill).toBeDefined();
    expect(recurringBill!.kind).toBe("recurring_bill");

    const ccBill = context.bills.find((b) => b.id === "cc-payment-cc1");
    expect(ccBill).toBeDefined();
    expect(ccBill!.kind).toBe("credit_card_payment");
  });

  it("under Privacy Mode, CC payment amount is redacted but merchant name is not", async () => {
    const mod = await setupMocks(true);
    vi.mocked(mod.getCreditCardBillingStatus).mockResolvedValue(fakeBilling(2000000) as never);

    const { buildAiContext } = await import("./context.js");
    const context = await buildAiContext(ctx);

    const ccBill = context.bills.find((b) => b.id === "cc-payment-cc1");
    expect(ccBill).toBeDefined();
    expect(ccBill!.expectedAmount).toEqual({ private: true });
    expect(ccBill!.merchant).toBe("HDFC Credit Card"); // non-monetary
    const serialized = JSON.stringify(context);
    expect(serialized).not.toContain("2000000");
  });

  it("getCreditCardBillingStatus returning null (unconfigured card) produces no CC payment item", async () => {
    const mod = await setupMocks(false);
    vi.mocked(mod.getCreditCardBillingStatus).mockResolvedValue(null as never);

    const { buildAiContext } = await import("./context.js");
    const context = await buildAiContext(ctx);

    expect(context.bills.find((b) => b.id === "cc-payment-cc1")).toBeUndefined();
    // Recurring bill still appears
    expect(context.bills.find((b) => b.id === "p1")).toBeDefined();
  });
});

// ── Prompt 9 (Financial Identity Privacy): AI context must never carry a
// card/account last4 suffix ───────────────────────────────────────────────
//
// This block previously asserted the OPPOSITE (that `formatAccountDisplayName`'s
// "•••• LAST4" suffix WAS present in what reaches the AI provider) -- that was
// the privacy leak itself. These tests now assert the suffix is absent, while
// confirming the plain name/institution-free identity still renders correctly
// and that UUIDs (never names) remain the real per-account distinguisher.

describe("buildAiContext — account/card identity sent to the AI provider never includes last4", () => {
  it("creditCards[].accountName omits the last4 suffix even when the account has one", async () => {
    const mod = await setupMocks(false);
    // Override listAccounts to include a CC with last4 set
    vi.mocked(mod.listAccounts).mockResolvedValue([
      {
        id: "cc-b4", user_id: "u1", type: "credit_card", name: "HDFC Regalia",
        currency: "INR", balance_minor: 0, credit_limit_minor: 5000000, credit_used_minor: 1500000,
        card_debt_minor: 1500000, issuer_credit_balance_minor: 0, cash_advance_pool_minor: 0,
        available_credit_minor: 3500000, utilization_percent: 30,
        market_value_minor: null, is_archived: false, created_at: "", updated_at: "",
        institution: "HDFC Bank", last4: "9876",
      },
    ] as never);
    vi.mocked(mod.getCreditCardBillingStatus).mockResolvedValue(null as never);

    const { buildAiContext } = await import("./context.js");
    const context = await buildAiContext(ctx);
    const cc = context.creditCards[0];
    expect(cc).toBeDefined();
    expect(cc!.accountName).toBe("HDFC Regalia");
    expect(cc!.accountName).not.toContain("9876");
    expect(cc!.accountName).not.toContain("••••");
    // UUID is never replaced
    expect(cc!.accountId).toBe("cc-b4");
  });

  it("creditCards[].accountName returns plain name when last4 is null (backward compatible)", async () => {
    const mod = await setupMocks(false);
    vi.mocked(mod.listAccounts).mockResolvedValue([
      {
        id: "cc-b4-null", user_id: "u1", type: "credit_card", name: "HDFC Credit Card",
        currency: "INR", balance_minor: 0, credit_limit_minor: 5000000, credit_used_minor: 1500000,
        card_debt_minor: 1500000, issuer_credit_balance_minor: 0, cash_advance_pool_minor: 0,
        available_credit_minor: 3500000, utilization_percent: 30,
        market_value_minor: null, is_archived: false, created_at: "", updated_at: "",
        institution: null, last4: null,
      },
    ] as never);
    vi.mocked(mod.getCreditCardBillingStatus).mockResolvedValue(null as never);

    const { buildAiContext } = await import("./context.js");
    const context = await buildAiContext(ctx);
    const cc = context.creditCards[0];
    expect(cc!.accountName).toBe("HDFC Credit Card");
  });

  it("CC payment item merchant omits the last4 suffix even when the account has one", async () => {
    const mod = await setupMocks(false);
    vi.mocked(mod.listAccounts).mockResolvedValue([
      {
        id: "cc-b4-merchant", user_id: "u1", type: "credit_card", name: "Axis Magnus",
        currency: "INR", balance_minor: 0, credit_limit_minor: 10000000, credit_used_minor: 2000000,
        card_debt_minor: 2000000, issuer_credit_balance_minor: 0, cash_advance_pool_minor: 0,
        available_credit_minor: 8000000, utilization_percent: 20,
        market_value_minor: null, is_archived: false, created_at: "", updated_at: "",
        institution: "Axis Bank", last4: "1234",
      },
    ] as never);
    vi.mocked(mod.getCreditCardBillingStatus).mockResolvedValue({
      openCycleBalanceMinor: 100000,
      statementBalanceMinor: 2000000,
      paymentStatus: "unpaid",
      obligation: { remainingMinor: 2000000, dueDate: "2026-10-10", status: "unpaid" },
      snapshot: { mostRecentClosedCycle: { cycleStart: "2026-09-01", cycleEnd: "2026-09-21", dueDate: "2026-10-10" }, openCycle: { cycleEnd: "2026-10-21", dueDate: "2026-11-10" } },
    } as never);

    const { buildAiContext } = await import("./context.js");
    const context = await buildAiContext(ctx);
    const ccPayment = context.bills.find((b) => b.id === "cc-payment-cc-b4-merchant");
    expect(ccPayment).toBeDefined();
    expect(ccPayment!.merchant).toBe("Axis Magnus");
    expect(ccPayment!.merchant).not.toContain("1234");
    expect(ccPayment!.merchant).not.toContain("••••");
    // Amount semantics unchanged
    expect(ccPayment!.kind).toBe("credit_card_payment");
  });

  it("two CC cards from the same institution and name share the same AI-safe accountName -- accountId is the real distinguisher, never a leaked suffix", async () => {
    const mod = await setupMocks(false);
    vi.mocked(mod.listAccounts).mockResolvedValue([
      {
        id: "cc-b4-a", user_id: "u1", type: "credit_card", name: "HDFC Regalia",
        currency: "INR", balance_minor: 0, credit_limit_minor: 5000000, credit_used_minor: 0,
        card_debt_minor: 0, issuer_credit_balance_minor: 0, cash_advance_pool_minor: 0,
        available_credit_minor: 5000000, utilization_percent: 0,
        market_value_minor: null, is_archived: false, created_at: "", updated_at: "",
        institution: "HDFC Bank", last4: "1111",
      },
      {
        id: "cc-b4-b", user_id: "u1", type: "credit_card", name: "HDFC Regalia",
        currency: "INR", balance_minor: 0, credit_limit_minor: 5000000, credit_used_minor: 0,
        card_debt_minor: 0, issuer_credit_balance_minor: 0, cash_advance_pool_minor: 0,
        available_credit_minor: 5000000, utilization_percent: 0,
        market_value_minor: null, is_archived: false, created_at: "", updated_at: "",
        institution: "HDFC Bank", last4: "2222",
      },
    ] as never);
    vi.mocked(mod.getCreditCardBillingStatus).mockResolvedValue(null as never);

    const { buildAiContext } = await import("./context.js");
    const context = await buildAiContext(ctx);
    const names = context.creditCards.map((c) => c.accountName);
    expect(names).toEqual(["HDFC Regalia", "HDFC Regalia"]);
    expect(new Set(names).size).toBe(1);
    // accountId remains the real per-card distinguisher Spensa must use in tool calls.
    const ids = context.creditCards.map((c) => c.accountId);
    expect(new Set(ids).size).toBe(2);
  });

  it("account snapshot name (via toAiAccountSummaryInput) omits the last4 suffix even when set", async () => {
    const mod = await setupMocks(false);
    vi.mocked(mod.listAccounts).mockResolvedValue([
      {
        id: "bank-b4", user_id: "u1", type: "bank", name: "SBI Salary Account",
        currency: "INR", balance_minor: 300000, credit_limit_minor: null, credit_used_minor: null,
        market_value_minor: null, is_archived: false, created_at: "", updated_at: "",
        institution: null, last4: "0012",
      },
    ] as never);

    const { buildAiContext } = await import("./context.js");
    const context = await buildAiContext(ctx);
    const account = context.financialSnapshot.accounts[0];
    expect(account?.name).toBe("SBI Salary Account");
    expect(account?.name).not.toContain("0012");
    // UUID is unchanged
    expect(account?.id).toBe("bank-b4");
  });
});
