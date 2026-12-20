import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@spencare/domain-application", () => ({
  listTransactions: vi.fn(),
  listCategories: vi.fn(),
  listTransactionItemSummaries: vi.fn(),
  listGmailDerivedTransactionIds: vi.fn(),
  getTransaction: vi.fn(),
  getTransactionItems: vi.fn(),
}));

import {
  getTransaction,
  listCategories,
  listGmailDerivedTransactionIds,
  listTransactionItemSummaries,
  listTransactions,
  type AuthContext,
} from "@spencare/domain-application";
import { READ_TOOLS } from "./readTools.js";

const ctx = {
  userId: "user-1",
  email: "user@example.com",
  supabase: {},
  serviceRoleSupabase: {},
} as unknown as AuthContext;

const handler = (name: string) => {
  const tool = READ_TOOLS.find((candidate) => candidate.definition.name === name);
  if (!tool) throw new Error(`Missing tool ${name}`);
  return tool;
};

function transaction(id: string) {
  return {
    id,
    type: "expense",
    merchant: `Merchant ${id}`,
    category_id: null,
    refund_event_id: null,
    refund_of_item_id: null,
    occurred_at: "2026-12-01T10:00:00Z",
    amount_minor: 100,
    currency: "INR",
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listCategories).mockResolvedValue([] as never);
  vi.mocked(listTransactionItemSummaries).mockResolvedValue([] as never);
  vi.mocked(listGmailDerivedTransactionIds).mockResolvedValue([]);
});

describe("Gmail-derived transaction exclusion", () => {
  it("searchTransactions omits transactions created from Gmail candidates", async () => {
    vi.mocked(listTransactions).mockResolvedValue([
      transaction("t1"),
      transaction("t2"),
    ] as never);
    vi.mocked(listGmailDerivedTransactionIds).mockResolvedValue(["t2"]);

    const result = (await handler("searchTransactions").execute(
      { ctx, privacyModeEnabled: false },
      {},
    )) as Array<{ id: string }>;

    expect(result.map((row) => row.id)).toEqual(["t1"]);
  });

  it("getTransactionDetails refuses a Gmail-derived transaction without returning financial fields", async () => {
    const gmailTransactionId = "22222222-2222-4222-8222-222222222222";
    vi.mocked(getTransaction).mockResolvedValue({
      ...transaction(gmailTransactionId),
      is_itemized: false,
    } as never);
    vi.mocked(listGmailDerivedTransactionIds).mockResolvedValue([gmailTransactionId]);

    const result = await handler("getTransactionDetails").execute(
      { ctx, privacyModeEnabled: false },
      { transactionId: gmailTransactionId },
    );

    expect(result).toEqual({
      unavailable: true,
      reason: expect.stringMatching(/Gmail/),
    });
    expect(result).not.toHaveProperty("merchant");
    expect(result).not.toHaveProperty("amount");
  });

  it("searchTransactions fails closed when the provenance lookup fails", async () => {
    vi.mocked(listTransactions).mockResolvedValue([transaction("t1")] as never);
    vi.mocked(listGmailDerivedTransactionIds).mockRejectedValue(new Error("db down"));

    await expect(
      handler("searchTransactions").execute({ ctx, privacyModeEnabled: false }, {}),
    ).rejects.toThrow("db down");
  });

  it("getTransactionDetails fails closed when the provenance lookup fails", async () => {
    const transactionId = "11111111-1111-4111-8111-111111111111";
    vi.mocked(getTransaction).mockResolvedValue({
      ...transaction(transactionId),
      is_itemized: false,
    } as never);
    vi.mocked(listGmailDerivedTransactionIds).mockRejectedValue(new Error("db down"));

    await expect(
      handler("getTransactionDetails").execute(
        { ctx, privacyModeEnabled: false },
        { transactionId },
      ),
    ).rejects.toThrow("db down");
  });

  it("getTransactionDetails still returns ordinary transactions", async () => {
    const ordinaryTransactionId = "11111111-1111-4111-8111-111111111111";
    vi.mocked(getTransaction).mockResolvedValue({
      ...transaction(ordinaryTransactionId),
      is_itemized: false,
    } as never);

    const result = (await handler("getTransactionDetails").execute(
      { ctx, privacyModeEnabled: false },
      { transactionId: ordinaryTransactionId },
    )) as { id: string };

    expect(result.id).toBe(ordinaryTransactionId);
  });
});
