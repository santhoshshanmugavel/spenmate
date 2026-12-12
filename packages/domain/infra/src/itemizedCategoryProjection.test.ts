import { describe, expect, it } from "vitest";
import { listCashFlowCategoryTransactions, listCategoryExpenseTransactions } from "./budgetsRepo.js";
import type { TypedSupabaseClient } from "./supabaseClients.js";

function clientWithRows(rows: unknown[][]) {
  const queries: Array<{ table: string; filters: unknown[][] }> = [];
  let index = 0;
  const client = {
    from(table: string) {
      const query = { table, filters: [] as unknown[][] };
      queries.push(query);
      const data = rows[index++] ?? [];
      const builder: Record<string, unknown> = {};
      for (const method of ["select", "eq", "in", "gte", "lte", "is", "not"]) {
        builder[method] = (...args: unknown[]) => {
          query.filters.push([method, ...args]);
          return builder;
        };
      }
      builder.then = (resolve: (value: unknown) => void) => resolve({ data, error: null });
      return builder;
    },
  };
  return { client: client as unknown as TypedSupabaseClient, queries };
}

describe("itemized category projections", () => {
  it("combines legacy purchases, child allocations and refunds with account and date filters", async () => {
    const { client, queries } = clientWithRows([
      [{ category_id: "legacy", amount_minor: 500 }],
      [
        { category_id: "groceries", amount_minor: 6000 },
        { category_id: "snacks", amount_minor: 8000 },
        { category_id: "groceries", amount_minor: 4000 },
        { category_id: "care", amount_minor: 27000 },
      ],
      [{ category_id: "groceries", amount_minor: 1000 }],
    ]);
    const result = await listCashFlowCategoryTransactions(client, "user", {
      periodStart: "2026-08-01", periodEnd: "2026-08-31", accountId: "account", mode: "expense",
    });
    expect(result.reduce((sum, row) => sum + row.amount_minor, 0)).toBe(44500);
    expect(result.filter((row) => row.category_id === "groceries")
      .reduce((sum, row) => sum + row.amount_minor, 0)).toBe(9000);
    expect(queries[0]!.filters).toContainEqual(["eq", "account_id", "account"]);
    expect(queries[1]!.filters).toContainEqual(["eq", "transactions.account_id", "account"]);
    expect(queries[2]!.filters).toContainEqual(["eq", "account_id", "account"]);
    expect(queries[0]!.filters).toContainEqual(["lte", "occurred_at", "2026-08-31T23:59:59.999+05:30"]);
  });

  it("returns negative category entries for refunds and includes the final day", async () => {
    const { client, queries } = clientWithRows([
      [],
      [{ transaction_id: "purchase", category_id: "groceries", amount_minor: 10000 }],
      [{ id: "refund", category_id: "groceries", amount_minor: 2500 }],
    ]);
    const result = await listCategoryExpenseTransactions(client, "user", {
      categoryIds: ["groceries"], periodStart: "2026-08-01", periodEnd: "2026-08-31",
    });
    expect(result).toEqual([
      { id: "purchase", category_id: "groceries", amount_minor: 10000 },
      { id: "refund", category_id: "groceries", amount_minor: -2500 },
    ]);
    expect(queries[1]!.filters).toContainEqual(["lte", "transactions.occurred_at", "2026-08-31T23:59:59.999+05:30"]);
    expect(queries[2]!.filters).toContainEqual(["is", "transfer_pair_id", null]);
  });
});
