import { describe, expect, it, vi } from "vitest";
import type { TypedSupabaseClient } from "@spencare/domain-infra";
import { buildDailySummaryContext } from "./dailySummary";

const { categoryProjection } = vi.hoisted(() => ({ categoryProjection: vi.fn() }));
vi.mock("@spencare/domain-infra", async (importOriginal) => ({
  ...await importOriginal<typeof import("@spencare/domain-infra")>(),
  listCashFlowCategoryTransactions: categoryProjection,
}));

function makeClient(rows: unknown[]) {
  const categories = [
    { id: "groceries", name: "Groceries" },
    { id: "snacks", name: "Snacks" },
    { id: "care", name: "Personal Care" },
  ];
  return {
    from(table: string) {
      const data = table === "transactions" ? rows : categories;
      const builder: Record<string, unknown> = {};
      for (const method of ["select", "eq", "in", "is", "gte", "lte"]) builder[method] = () => builder;
      builder.then = (resolve: (result: unknown) => void) => resolve({ data, error: null });
      return builder;
    },
  } as unknown as TypedSupabaseClient;
}

describe("daily summary financial reconciliation", () => {
  it("counts one purchase once, offsets a partial refund, and reports item categories", async () => {
    categoryProjection.mockResolvedValue([
      { category_id: "groceries", amount_minor: 6000 },
      { category_id: "snacks", amount_minor: 8000 },
      { category_id: "groceries", amount_minor: 4000 },
      { category_id: "care", amount_minor: 27000 },
      { category_id: "groceries", amount_minor: -2500 },
    ]);
    const client = makeClient([
      { amount_minor: 45000, currency: "INR", type: "expense", category_id: null, description: "Instamart", refund_of_item_id: null },
      { amount_minor: 2500, currency: "INR", type: "income", category_id: "groceries", description: "Refund", refund_of_item_id: "milk" },
    ]);
    const result = await buildDailySummaryContext(client, "owner",
      { start: "2026-01-01T00:00:00Z", end: "2026-01-01T23:59:59Z" }, "INR", "2026-01-01");
    expect(result.spentMinor).toBe(42500);
    expect(result.incomeMinor).toBe(0);
    expect(result.netMinor).toBe(-42500);
    expect(result.transactionCount).toBe(2);
    expect(result.expenseCount).toBe(1);
    expect(result.categoryBreakdown).toEqual([
      { name: "Personal Care", totalMinor: 27000 },
      { name: "Snacks", totalMinor: 8000 },
      { name: "Groceries", totalMinor: 7500 },
    ]);
  });
});
