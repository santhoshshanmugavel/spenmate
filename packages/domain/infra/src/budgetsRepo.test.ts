import { describe, expect, it, vi } from "vitest";
import type { TypedSupabaseClient } from "./supabaseClients.js";
import {
  getCategorySpending,
  listCategoryExpenseTransactions,
  listCategoryRefundTransactions,
} from "./budgetsRepo.js";

function makeClient() {
  const calls: Array<[string, ...unknown[]]> = [];
  const builder: Record<string, unknown> = {};
  for (const method of ["select", "eq", "or", "in", "is", "not", "gte", "lt", "lte"]) {
    builder[method] = vi.fn((...args: unknown[]) => {
      calls.push([method, ...args]);
      return builder;
    });
  }
  builder.then = (resolve: (value: { data: unknown[]; error: null }) => unknown) =>
    Promise.resolve({ data: [], error: null }).then(resolve);
  return {
    client: { from: vi.fn(() => builder) } as unknown as TypedSupabaseClient,
    calls,
  };
}

describe("budget usage period boundary", () => {
  it.each([
    ["expense", listCategoryExpenseTransactions],
    ["refund", listCategoryRefundTransactions],
  ])("uses the same exclusive IST midnight as recommendations for %s", async (_kind, query) => {
    const { client, calls } = makeClient();
    await query(client, "user-a", {
      categoryIds: ["category-a"],
      periodStart: "2026-10-01",
      periodEnd: "2026-10-31",
    });

    expect(calls).toContainEqual(["gte", "occurred_at", "2026-10-01T00:00:00+05:30"]);
    expect(calls).toContainEqual(["lt", "occurred_at", "2026-11-01T00:00:00+05:30"]);
    expect(calls.some(([method, column]) => method === "lte" && column === "occurred_at")).toBe(false);
  });

  it("uses the shared exclusive upper bound in the legacy aggregate usage query", async () => {
    const { client, calls } = makeClient();
    await getCategorySpending(client, "user-a", {
      categoryIds: ["category-a"],
      periodStart: "2026-12-01",
      periodEnd: "2026-12-31",
    });

    expect(calls).toContainEqual(["gte", "occurred_at", "2026-12-01T00:00:00+05:30"]);
    expect(calls).toContainEqual(["lt", "occurred_at", "2027-01-01T00:00:00+05:30"]);
  });
});
