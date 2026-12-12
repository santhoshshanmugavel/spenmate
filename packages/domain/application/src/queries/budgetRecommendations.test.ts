import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthContext } from "../types.js";

const listCategoriesMock = vi.fn();
const searchTransactionsMock = vi.fn();

vi.mock("@spencare/domain-infra", () => ({
  listCategories: (...args: unknown[]) => listCategoriesMock(...args),
  searchTransactions: (...args: unknown[]) => searchTransactionsMock(...args),
}));

const { getBudgetRecommendations, redactBudgetRecommendations } = await import("./budgetRecommendations.js");

function makeCtx(): AuthContext {
  return {
    userId: "user-a",
    email: "a@example.com",
    supabase: {} as AuthContext["supabase"],
    serviceRoleSupabase: {} as AuthContext["serviceRoleSupabase"],
  };
}

function transaction(
  id: string,
  amount_minor: number,
  occurred_at: string,
  type: "expense" | "income",
  refund_event_id: string | null = null,
) {
  return {
    id,
    user_id: "user-a",
    account_id: "account-a",
    type,
    amount_minor,
    currency: "INR",
    category_id: "category-a",
    item_name: null,
    merchant: null,
    description: null,
    occurred_at,
    status: "posted",
    transfer_pair_id: null,
    goal_id: null,
    bill_prediction_id: null,
    refund_event_id,
  };
}

describe("getBudgetRecommendations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listCategoriesMock.mockResolvedValue([
      { id: "category-a", name: "Dining", icon: null, is_system: true },
      { id: "category-b", name: "Transport", icon: null, is_system: true },
    ]);
    searchTransactionsMock.mockImplementation(
      async (_client: unknown, _userId: string, options: { type: "expense" | "refund"; cursor?: unknown }) => ({
        transactions: options.type === "expense"
          ? [
              transaction("aug", 10_000, "2026-08-31T17:00:00.000Z", "expense"),
              transaction("sep", 20_000, "2026-09-15T06:00:00.000Z", "expense"),
              // UTC September 30 at 20:00 is October 1 in IST.
              transaction("oct", 40_000, "2026-09-30T20:00:00.000Z", "expense"),
            ]
          : [transaction("refund", 5_000, "2026-09-20T06:00:00.000Z", "income", "refund-event")],
        nextCursor: null,
      }),
    );
  });

  it("uses completed months, groups dates by IST month, and nets linked refunds", async () => {
    const recommendations = await getBudgetRecommendations(makeCtx(), "2026-11-01");
    const dining = recommendations.find((recommendation) => recommendation.categoryId === "category-a")!;

    expect(dining).toMatchObject({
      eligible: true,
      averageSpendMinor: 21_667,
      suggestedLimitMinor: 21_667,
      months: [
        { periodStart: "2026-08-01", spendMinor: 10_000 },
        { periodStart: "2026-09-01", spendMinor: 15_000 },
        { periodStart: "2026-10-01", spendMinor: 40_000 },
      ],
    });
    expect(searchTransactionsMock).toHaveBeenCalledWith(
      expect.anything(),
      "user-a",
      expect.objectContaining({
        type: "expense",
        occurredFrom: "2026-08-01",
        occurredTo: "2026-10-31",
        pageSize: 100,
      }),
    );
    expect(searchTransactionsMock).toHaveBeenCalledWith(
      expect.anything(),
      "user-a",
      expect.objectContaining({ type: "refund" }),
    );
  });

  it("reports insufficient history instead of inventing zero-spend months", async () => {
    searchTransactionsMock.mockResolvedValue({ transactions: [], nextCursor: null });
    const recommendations = await getBudgetRecommendations(makeCtx(), "2026-11-01");
    expect(recommendations[0]).toMatchObject({
      eligible: false,
      reason: "insufficient_history",
      observedMonths: 0,
    });
  });

  it("paginates the complete history rather than estimating from only the first page", async () => {
    searchTransactionsMock.mockImplementation(
      async (_client: unknown, _userId: string, options: { type: "expense" | "refund"; cursor?: { id: string } }) => {
        if (options.type === "refund") return { transactions: [], nextCursor: null };
        if (!options.cursor) {
          return {
            transactions: [
              transaction("aug", 10_000, "2026-08-10T00:00:00.000Z", "expense"),
              transaction("sep", 20_000, "2026-09-10T00:00:00.000Z", "expense"),
            ],
            nextCursor: { occurredAt: "2026-09-10T00:00:00.000Z", id: "sep" },
          };
        }
        return {
          transactions: [transaction("oct", 30_000, "2026-10-10T00:00:00.000Z", "expense")],
          nextCursor: null,
        };
      },
    );

    const recommendations = await getBudgetRecommendations(makeCtx(), "2026-11-01");
    expect(recommendations[0]).toMatchObject({ eligible: true, suggestedLimitMinor: 20_000 });
    expect(searchTransactionsMock).toHaveBeenCalledTimes(3);
  });

  it("does not query transaction data for a category the user cannot access", async () => {
    expect(
      await getBudgetRecommendations(makeCtx(), "2026-11-01", { categoryId: "unknown" }),
    ).toEqual([]);
    expect(searchTransactionsMock).not.toHaveBeenCalled();
  });

  it("redacts amounts before the recommendation data reaches an AI/MCP provider", async () => {
    const [recommendation] = await getBudgetRecommendations(makeCtx(), "2026-11-01");
    const [redacted] = redactBudgetRecommendations([recommendation!], true);
    expect(redacted?.suggestedLimitMinor).toEqual({ private: true });
    expect(redacted?.months[0]?.spendMinor).toEqual({ private: true });
    expect(redacted?.months[0]?.hasRecordedActivity).toBe(true);
  });
});
