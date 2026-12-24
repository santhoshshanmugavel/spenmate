import { describe, expect, it, vi } from "vitest";
import type { TypedSupabaseClient } from "@spencare/domain-infra";
import type { AuthContext } from "../types.js";
import { listGmailDerivedTransactionIds } from "./gmailDerivedTransactions.js";

interface FakeData {
  candidates: Array<{ created_transaction_id: string | null }>;
  liveTransactions: Array<{ id: string }>;
  candidateError?: { message: string };
  transactionError?: { message: string };
}

function makeCtx(fake: FakeData): AuthContext {
  const from = vi.fn((table: string) => {
    if (table === "gmail_financial_candidates") {
      return {
        select: () => ({
          eq: () => ({
            not: () =>
              Promise.resolve({
                data: fake.candidates,
                error: fake.candidateError ?? null,
              }),
          }),
        }),
      };
    }
    return {
      select: () => ({
        eq: () => ({
          in: () => ({
            is: () =>
              Promise.resolve({
                data: fake.liveTransactions,
                error: fake.transactionError ?? null,
              }),
          }),
        }),
      }),
    };
  });
  return {
    userId: "user-1",
    email: "user@example.com",
    supabase: { from } as unknown as TypedSupabaseClient,
    serviceRoleSupabase: {} as TypedSupabaseClient,
  };
}

describe("listGmailDerivedTransactionIds", () => {
  it("returns transaction ids still linked from Gmail candidates", async () => {
    await expect(
      listGmailDerivedTransactionIds(
        makeCtx({
          candidates: [{ created_transaction_id: "t2" }],
          liveTransactions: [{ id: "t2" }],
        }),
      ),
    ).resolves.toEqual(["t2"]);
  });

  it("excludes soft-deleted transactions so deleting them clears the AI gate", async () => {
    await expect(
      listGmailDerivedTransactionIds(
        makeCtx({
          candidates: [{ created_transaction_id: "t2" }],
          liveTransactions: [],
        }),
      ),
    ).resolves.toEqual([]);
  });

  it("skips the transaction lookup when no candidate links exist", async () => {
    const ctx = makeCtx({ candidates: [], liveTransactions: [] });
    await expect(listGmailDerivedTransactionIds(ctx)).resolves.toEqual([]);
  });

  it("fails closed by propagating database errors", async () => {
    await expect(
      listGmailDerivedTransactionIds(
        makeCtx({
          candidates: [{ created_transaction_id: "t2" }],
          liveTransactions: [],
          transactionError: { message: "db down" },
        }),
      ),
    ).rejects.toEqual({ message: "db down" });
  });
});
