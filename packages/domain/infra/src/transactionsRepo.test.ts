import { describe, expect, it, vi } from "vitest";
import { callDeleteTransaction, searchTransactions } from "./transactionsRepo.js";
import type { TypedSupabaseClient } from "./supabaseClients.js";

function makeClient() {
  const calls: Array<[string, ...unknown[]]> = [];
  const builder: Record<string, unknown> = {};
  const chainMethods = ["select", "eq", "is", "not", "in", "gte", "gt", "lte", "lt", "or", "order", "range"];
  for (const method of chainMethods) {
    builder[method] = vi.fn((...args: unknown[]) => {
      calls.push([method, ...args]);
      return builder;
    });
  }
  builder.limit = vi.fn((...args: unknown[]) => {
    calls.push(["limit", ...args]);
    return Promise.resolve({ data: [], error: null });
  });
  builder.then = (resolve: (value: { data: unknown[]; error: null }) => unknown) =>
    Promise.resolve({ data: [], error: null }).then(resolve);
  const client = {
    from: vi.fn((table: string) => {
      calls.push(["from", table]);
      return builder;
    }),
  } as unknown as TypedSupabaseClient;
  return { client, calls };
}

describe("searchTransactions budget history filters", () => {
  it("classifies both item-linked and refund-event income ledger entries as refunds", async () => {
    const { client, calls } = makeClient();

    await searchTransactions(client, "user-a", {
      type: "refund",
      categoryId: "category-a",
      occurredFrom: "2026-08-01",
      occurredTo: "2026-10-31",
    });

    expect(calls).toContainEqual(["eq", "type", "income"]);
    expect(calls).toContainEqual(["or", "refund_event_id.not.is.null,refund_of_item_id.not.is.null"]);
    expect(calls).toContainEqual(["is", "transfer_pair_id", null]);
    expect(calls).toContainEqual(["or", "category_id.eq.category-a"]);
    expect(calls).toContainEqual(["is", "deleted_at", null]);
    expect(calls).toContainEqual(["lt", "occurred_at", "2026-11-01T00:00:00+05:30"]);
    expect(calls).not.toContainEqual(["lte", "occurred_at", expect.anything()]);
  });

  it("keeps timestamp upper bounds inclusive without changing their value", async () => {
    const { client, calls } = makeClient();
    await searchTransactions(client, "user-a", { occurredTo: "2026-10-31T18:30:00.000Z" });
    expect(calls).toContainEqual(["lte", "occurred_at", "2026-10-31T18:30:00.000Z"]);
    expect(calls).not.toContainEqual(["lt", "occurred_at", expect.anything()]);
  });

  it("keeps expense history separate from transfers", async () => {
    const { client, calls } = makeClient();

    await searchTransactions(client, "user-a", { type: "expense" });

    expect(calls).toContainEqual(["eq", "type", "expense"]);
    expect(calls).toContainEqual(["is", "transfer_pair_id", null]);
  });
});

describe("listTransactions date-only upper bound", () => {
  it("uses an exclusive next IST midnight", async () => {
    const { client, calls } = makeClient();
    const { listTransactions } = await import("./transactionsRepo.js");
    await listTransactions(client, "user-a", { occurredTo: "2026-10-31" });
    expect(calls).toContainEqual(["lt", "occurred_at", "2026-11-01T00:00:00+05:30"]);
  });
});

describe("refund-event transaction deletion", () => {
  it("reverses the main refund event instead of deleting its ledger row", async () => {
    const rpc = vi.fn().mockResolvedValue({ error: null });
    const client = { rpc } as unknown as TypedSupabaseClient;
    await callDeleteTransaction(client, "user-a", "ledger-row", { refundEventId: "refund-event" });
    expect(rpc).toHaveBeenCalledWith("reverse_refund", {
      p_user_id: "user-a",
      p_refund_id: "refund-event",
      p_note: "Refund reversal requested from transaction history",
    });
  });
});
