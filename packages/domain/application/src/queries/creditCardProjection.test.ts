import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountRow } from "@spencare/domain-infra";
import type { AuthContext } from "../types.js";

const listAccountsMock = vi.fn();
const getAccountMock = vi.fn();
const getCreditCardAccountingMock = vi.fn();

vi.mock("@spencare/domain-infra", () => ({
  listAccounts: (...args: unknown[]) => listAccountsMock(...args),
  getAccount: (...args: unknown[]) => getAccountMock(...args),
  getCreditCardAccounting: (...args: unknown[]) => getCreditCardAccountingMock(...args),
}));

const { getAccountBalance, listAccounts } = await import("./accounts.js");

const rawHistoricalCard: AccountRow = {
  id: "card-1",
  user_id: "owner-1",
  type: "credit_card",
  name: "Card",
  currency: "INR",
  balance_minor: 0,
  credit_limit_minor: 3_000_000,
  credit_used_minor: -500_000,
  market_value_minor: null,
  is_archived: false,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  statement_close_day: null,
  payment_due_day: null,
  institution: null,
  last4: null,
  card_network: null,
};

const issuerCreditProjection = {
  account_id: "card-1",
  credit_used_signed_minor: -500_000,
  credit_limit_minor: 3_000_000,
  cash_advance_pool_minor: 0,
  card_debt_minor: 0,
  issuer_credit_balance_minor: 500_000,
  available_credit_minor: 3_000_000,
  utilization_percent: 0,
};

const ctx = {
  userId: "owner-1",
  email: "owner@example.com",
  supabase: {} as AuthContext["supabase"],
  serviceRoleSupabase: {} as AuthContext["serviceRoleSupabase"],
} satisfies AuthContext;

describe("application credit-card projection contract", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getCreditCardAccountingMock.mockResolvedValue(issuerCreditProjection);
  });

  it("uses the RPC projection for a historical signed issuer-credit account", async () => {
    listAccountsMock.mockResolvedValue([rawHistoricalCard]);

    const [account] = await listAccounts(ctx);

    expect(getCreditCardAccountingMock).toHaveBeenCalledWith(ctx.supabase, ctx.userId, "card-1");
    expect(account).toMatchObject({
      card_debt_minor: 0,
      issuer_credit_balance_minor: 500_000,
      cash_advance_pool_minor: 0,
      available_credit_minor: 3_000_000,
      utilization_percent: 0,
    });
  });

  it("does not invent a compatibility fallback when the shared projection is unavailable", async () => {
    listAccountsMock.mockResolvedValue([rawHistoricalCard]);
    getCreditCardAccountingMock.mockResolvedValue(null);

    await expect(listAccounts(ctx)).rejects.toThrow(/projection unavailable/);
  });

  it("returns AccountBalance directly from the shared projection", async () => {
    getAccountMock.mockResolvedValue(rawHistoricalCard);

    await expect(getAccountBalance(ctx, "card-1")).resolves.toEqual({
      type: "credit_card",
      currency: "INR",
      creditLimitMinor: 3_000_000,
      cardDebtMinor: 0,
      availableCreditMinor: 3_000_000,
      issuerCreditBalanceMinor: 500_000,
      cashAdvancePoolMinor: 0,
      utilizationPercent: 0,
    });
  });
});
