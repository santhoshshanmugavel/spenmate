import { describe, expect, it } from "vitest";
import { callConfirmCommand, cancelMcpConfirmation } from "./pendingConfirmationsRepo.js";

/**
 * `confirm_command`'s `confirmation_expired` branch returns a structured
 * `{ error: "confirmation_expired" }` body at HTTP 200 instead of raising a
 * Postgres exception (the migration explains why: raising there would have
 * silently rolled back the branch's own `status = 'expired'` update).
 * `callConfirmCommand` is the one place that re-normalizes that shape back
 * into a thrown error so every other caller keeps a single, uniform
 * "confirm rejected" contract.
 */
function fakeRpcClient(rpcResult: { data: unknown; error: unknown }, commandType = "createTransaction") {
  const query = {
    select() { return this; },
    eq() { return this; },
    async maybeSingle() {
      return { data: { id: "conf-1", command_type: commandType }, error: null };
    },
  };
  return {
    rpc: async () => rpcResult,
    from: () => query,
  } as never;
}

function fakeCancelClient(rows: { id: string }[]) {
  const eqCalls: [string, unknown][] = [];
  const updateCalls: Record<string, unknown>[] = [];
  const query = {
    update(payload: Record<string, unknown>) {
      updateCalls.push(payload);
      return this;
    },
    eq(column: string, value: unknown) {
      eqCalls.push([column, value]);
      return this;
    },
    select() {
      return Promise.resolve({ data: rows, error: null });
    },
  };
  return { client: { from: () => query } as never, eqCalls, updateCalls };
}

describe("cancelMcpConfirmation", () => {
  it("scopes the atomic pending-only cancellation to MCP-originated proposals", async () => {
    const { client, eqCalls, updateCalls } = fakeCancelClient([{ id: "conf-1" }]);

    await expect(cancelMcpConfirmation(client, "u1", "conf-1")).resolves.toBe(true);

    expect(eqCalls).toEqual([
      ["id", "conf-1"],
      ["user_id", "u1"],
      ["source", "mcp"],
      ["status", "pending"],
    ]);
    expect(updateCalls[0]).toMatchObject({ status: "cancelled" });
  });

  it("reports a no-op as false instead of claiming success", async () => {
    const { client } = fakeCancelClient([]);
    await expect(cancelMcpConfirmation(client, "u1", "conf-1")).resolves.toBe(false);
  });
});

describe("callConfirmCommand — normalizes the RPC's non-throwing error shape", () => {
  it("throws when the RPC returns a structured { error } body, even though PostgREST reported no error", async () => {
    const client = fakeRpcClient({ data: { error: "confirmation_expired" }, error: null });
    await expect(callConfirmCommand(client, "user-1", "conf-1")).rejects.toThrow("confirmation_expired");
  });

  it("returns the record as-is on a genuine success (no error field)", async () => {
    const client = fakeRpcClient({ data: { id: "txn-1", amount_minor: 500 }, error: null });
    const result = await callConfirmCommand(client, "user-1", "conf-1");
    expect(result).toEqual({ id: "txn-1", amount_minor: 500 });
  });

  it("still throws the real Postgres error for a genuine RPC-level failure (e.g. not_authorized)", async () => {
    const client = fakeRpcClient({ data: null, error: { message: "not_authorized", code: "P0001" } });
    await expect(callConfirmCommand(client, "user-1", "conf-1")).rejects.toMatchObject({ message: "not_authorized" });
  });

  it("routes itemized proposals through the atomic itemized confirmation RPC", async () => {
    const calls: string[] = [];
    const client = {
      from: () => ({
        select() { return this; },
        eq() { return this; },
        async maybeSingle() {
          return { data: { id: "conf-1", command_type: "createItemizedTransaction" }, error: null };
        },
      }),
      rpc: async (name: string) => {
        calls.push(name);
        return { data: { id: "txn-1" }, error: null };
      },
    } as never;
    await callConfirmCommand(client, "user-1", "conf-1", "mcp");
    expect(calls).toEqual(["confirm_itemized_transaction"]);
  });

  it("routes main refund-event delete confirmations through the refund reversal RPC", async () => {
    const calls: string[] = [];
    let read = 0;
    const client = {
      from: () => {
        const result = read++ === 0
          ? { id: "conf-1", command_type: "deleteTransaction", payload: { transactionId: "ledger-row" } }
          : { refund_event_id: "refund-event" };
        return {
          select() { return this; },
          eq() { return this; },
          async maybeSingle() { return { data: result, error: null }; },
        };
      },
      rpc: async (name: string) => {
        calls.push(name);
        return { data: { reversed: true }, error: null };
      },
    } as never;
    const result = await callConfirmCommand(client, "user-1", "conf-1", "mcp");
    expect(result).toEqual({ reversed: true });
    expect(calls).toEqual(["confirm_refund_transaction_delete"]);
  });
});
