import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountRow } from "@spencare/domain-infra";

const getSafeToSpendMock = vi.fn();
const listAccountsMock = vi.fn();
const listGoalsMock = vi.fn();
const getUpcomingBillsMock = vi.fn();
const getCashFlowOverviewMock = vi.fn();
const getNetWorthMock = vi.fn();
const getCreditCardBillingStatusMock = vi.fn();

vi.mock("./safeToSpend.js", () => ({ getSafeToSpend: (...args: unknown[]) => getSafeToSpendMock(...args) }));
vi.mock("./accounts.js", () => ({
  listAccounts: (...args: unknown[]) => listAccountsMock(...args),
  requireCreditCardAccounting: (account: AccountRow) => ({
    cardDebtMinor: account.card_debt_minor,
    issuerCreditBalanceMinor: account.issuer_credit_balance_minor,
    cashAdvancePoolMinor: account.cash_advance_pool_minor,
    availableCreditMinor: account.available_credit_minor,
    utilizationPercent: account.utilization_percent,
  }),
}));
vi.mock("./goals.js", () => ({ listGoals: (...args: unknown[]) => listGoalsMock(...args) }));
vi.mock("./cashFlow.js", () => ({
  getUpcomingBills: (...args: unknown[]) => getUpcomingBillsMock(...args),
  getCashFlowOverview: (...args: unknown[]) => getCashFlowOverviewMock(...args),
}));
vi.mock("./netWorth.js", () => ({ getNetWorth: (...args: unknown[]) => getNetWorthMock(...args) }));
vi.mock("../services/creditCardPayment.js", () => ({
  getCreditCardBillingStatus: (...args: unknown[]) => getCreditCardBillingStatusMock(...args),
}));
const listCreditRelationshipsMock = vi.fn();
vi.mock("../commands/creditRelationships.js", () => ({
  listCreditRelationships: (...args: unknown[]) => listCreditRelationshipsMock(...args),
}));

const { getDashboardSummary } = await import("./dashboard.js");

describe("getDashboardSummary — shared credit-card projection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSafeToSpendMock.mockResolvedValue({});
    listGoalsMock.mockResolvedValue([]);
    getUpcomingBillsMock.mockResolvedValue([]);
    getCashFlowOverviewMock.mockResolvedValue({});
    getNetWorthMock.mockResolvedValue({});
    getCreditCardBillingStatusMock.mockResolvedValue(null);
    listCreditRelationshipsMock.mockResolvedValue([]);
  });

  it("passes through debt, credit, advance, available credit, and utilization without reading signed legacy position", async () => {
    const account: AccountRow = {
      id: "card-1",
      user_id: "user-1",
      type: "credit_card",
      name: "Card",
      currency: "INR",
      balance_minor: 0,
      credit_limit_minor: 3_000_000,
      credit_used_minor: -999_999,
      market_value_minor: null,
      is_archived: false,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
      statement_close_day: null,
      payment_due_day: null,
      institution: null,
      last4: null,
  card_network: null,
      card_debt_minor: 300_000,
      issuer_credit_balance_minor: 0,
      cash_advance_pool_minor: 0,
      available_credit_minor: 2_700_000,
      utilization_percent: 10,
    };
    listAccountsMock.mockResolvedValue([account]);

    const summary = await getDashboardSummary({
      userId: "user-1",
      email: "user@example.com",
      supabase: {} as never,
      serviceRoleSupabase: {} as never,
    });

    expect(summary.creditMetrics.cards[0]).toMatchObject({
      outstandingMinor: 300_000,
      issuerCreditBalanceMinor: 0,
      cashAdvancePoolMinor: 0,
      availableCreditMinor: 2_700_000,
      utilizationPercent: 10,
    });
    expect(summary.creditMetrics.totalOutstandingMinor).toBe(300_000);
    expect(summary.creditMetrics.totalLimitMinor).toBe(3_000_000);
    expect(summary.creditMetrics.utilizationPercent).toBe(10);
  });

  it("does not count shared member account limits as active limits", async () => {
    const shared = (id: string): AccountRow => ({
      id,
      user_id: "user-1",
      type: "credit_card",
      name: id,
      currency: "INR",
      balance_minor: 0,
      credit_limit_minor: null,
      credit_used_minor: 2_000,
      market_value_minor: null,
      is_archived: false,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
      statement_close_day: null,
      payment_due_day: null,
      institution: null,
      last4: null,
  card_network: null,
      card_debt_minor: 2_000,
      issuer_credit_balance_minor: 0,
      cash_advance_pool_minor: 0,
      available_credit_minor: 0,
      utilization_percent: 0,
    });
    const standalone: AccountRow = {
      ...shared("standalone"),
      credit_limit_minor: 5_000_000,
      available_credit_minor: 4_999_000,
      utilization_percent: 0.02,
    };
    listAccountsMock.mockResolvedValue([shared("shared-a"), shared("shared-b"), standalone]);
    const summary = await getDashboardSummary({
      userId: "user-1",
      email: "user@example.com",
      supabase: {} as never,
      serviceRoleSupabase: {} as never,
    });
    expect(summary.creditMetrics.totalLimitMinor).toBe(5_000_000);
    expect(summary.creditMetrics.totalOutstandingMinor).toBe(6_000);
  });

  it("accountName uses canonical formatter — includes last4 suffix when present", async () => {
    const account: AccountRow = {
      id: "card-b3-1",
      user_id: "user-1",
      type: "credit_card",
      name: "HDFC Pixel Pay",
      currency: "INR",
      balance_minor: 0,
      credit_limit_minor: 3_000_000,
      credit_used_minor: 0,
      market_value_minor: null,
      is_archived: false,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
      statement_close_day: null,
      payment_due_day: null,
      institution: "HDFC Bank",
      last4: "1234",
  card_network: null,
      card_debt_minor: 500_000,
      issuer_credit_balance_minor: 0,
      cash_advance_pool_minor: 0,
      available_credit_minor: 2_500_000,
      utilization_percent: 17,
    };
    listAccountsMock.mockResolvedValue([account]);
    const summary = await getDashboardSummary({
      userId: "user-1",
      email: "user@example.com",
      supabase: {} as never,
      serviceRoleSupabase: {} as never,
    });
    expect(summary.creditMetrics.cards[0]?.accountName).toBe("HDFC Pixel Pay (•••• 1234)");
  });

  it("accountName uses canonical formatter — returns name only when last4 is null", async () => {
    const account: AccountRow = {
      id: "card-b3-2",
      user_id: "user-1",
      type: "credit_card",
      name: "ICICI Coral",
      currency: "INR",
      balance_minor: 0,
      credit_limit_minor: 2_000_000,
      credit_used_minor: 0,
      market_value_minor: null,
      is_archived: false,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
      statement_close_day: null,
      payment_due_day: null,
      institution: null,
      last4: null,
  card_network: null,
      card_debt_minor: 200_000,
      issuer_credit_balance_minor: 0,
      cash_advance_pool_minor: 0,
      available_credit_minor: 1_800_000,
      utilization_percent: 10,
    };
    listAccountsMock.mockResolvedValue([account]);
    const summary = await getDashboardSummary({
      userId: "user-1",
      email: "user@example.com",
      supabase: {} as never,
      serviceRoleSupabase: {} as never,
    });
    expect(summary.creditMetrics.cards[0]?.accountName).toBe("ICICI Coral");
  });

  it("counts a shared relationship limit exactly once and includes it in utilization", async () => {
    const member = (id: string): AccountRow => ({
      id, user_id: "user-1", type: "credit_card", name: id, currency: "INR",
      balance_minor: 0, credit_limit_minor: null, credit_used_minor: 20_000, market_value_minor: null,
      is_archived: false, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
      statement_close_day: null, payment_due_day: null,
      institution: null, last4: null,
  card_network: null,
      credit_relationship_id: "rel-1",
      card_debt_minor: 20_000, issuer_credit_balance_minor: 0, cash_advance_pool_minor: 0,
      available_credit_minor: 0, utilization_percent: 0,
    });
    listAccountsMock.mockResolvedValue([member("m-a"), member("m-b")]);
    listCreditRelationshipsMock.mockResolvedValue([{ id: "rel-1", creditLimitMinor: 7_500_000 }]);
    const summary = await getDashboardSummary({
      userId: "user-1", email: "user@example.com", supabase: {} as never, serviceRoleSupabase: {} as never,
    });
    expect(summary.creditMetrics.totalLimitMinor).toBe(7_500_000); // counted once, not 15_000_000
    expect(summary.creditMetrics.totalOutstandingMinor).toBe(40_000);
    expect(summary.creditMetrics.utilizationPercent).toBe(1); // round(40000/7500000*100)=1
  });
});
