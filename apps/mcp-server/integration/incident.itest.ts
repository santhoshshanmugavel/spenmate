import { describe, expect, it } from "vitest";
import { approveInWeb, approveOrThrow, connect, createTestUser, rows } from "./harness.js";
import { createCard, createCategory } from "./fixtures.js";

/**
 * The reported customer incident, reproduced with synthetic data: one Instamart
 * purchase of INR 255.69 with eight items on a UPI credit card, dated 2026-12-27.
 */
const ITEM_AMOUNTS = [2900, 2500, 2000, 4500, 2000, 4971, 5500, 1198];
const TOTAL = 25569;

async function scenario() {
  const user = await createTestUser();
  const mcp = await connect(user);
  const cardId = await createCard(user, mcp);
  const categoryId = await createCategory(user, mcp, "Snacks");
  const id = await mcp.propose("proposeAddItemizedExpense", {
    kind: "expense",
    accountId: cardId,
    amountMinor: TOTAL,
    merchant: "Instamart",
    occurredAt: "2026-12-27",
    items: ITEM_AMOUNTS.map((amountMinor, index) => ({ name: `Item ${index + 1}`, amountMinor, categoryId })),
  });
  return { user, mcp, cardId, categoryId, id };
}

async function verify(userId: string, cardId: string, categoryId: string) {
  const transactions = await rows("transactions", { user_id: userId });
  expect(transactions).toHaveLength(1);
  const [parent] = transactions;
  expect(parent).toMatchObject({ amount_minor: TOTAL, type: "expense", account_id: cardId, is_itemized: true, creation_source: "mcp" });
  expect(parent.merchant).toContain("Instamart");
  // A date-only entry is stored as that calendar day in IST, never another day.
  expect(new Date(parent.occurred_at).toISOString()).toBe("2026-12-26T18:30:00.000Z");
  const items = await rows("transaction_items", { transaction_id: parent.id });
  expect(items).toHaveLength(8);
  expect(items.reduce((sum, item) => sum + Number(item.amount_minor), 0)).toBe(TOTAL);
  expect(items.every((item) => item.category_id === categoryId)).toBe(true);
  const [card] = await rows("accounts", { id: cardId });
  expect(Number(card.credit_used_minor)).toBe(TOTAL);
  return parent;
}

describe("customer incident", () => {
  it("direct execution records one itemized purchase, updates it in place, no duplicate on replay", async () => {
    expect(ITEM_AMOUNTS.reduce((a, b) => a + b, 0)).toBe(TOTAL);
    const { user, mcp, cardId, categoryId, id } = await scenario();

    // Direct-action: confirmMcpAction executes immediately without a web approval page.
    const reply = await mcp.call("confirmMcpAction", { confirmationId: id });
    expect(reply.data).toMatchObject({ executed: true });
    const parent = await verify(user.userId, cardId, categoryId);

    // Replay is rejected — the proposal is already confirmed.
    expect((await mcp.call("confirmMcpAction", { confirmationId: id })).isError).toBe(true);
    await verify(user.userId, cardId, categoryId);

    const persisted = await mcp.call("getTransaction", { transactionId: parent.id });
    expect(persisted.isError).toBe(false);
    expect(JSON.stringify(persisted.data)).toContain("Instamart");

    const update = await mcp.propose("proposeUpdateTransaction", { transactionId: parent.id, merchant: "Swiggy Instamart" });
    const updateReply = await mcp.call("confirmMcpAction", { confirmationId: update });
    expect(updateReply.data).toMatchObject({ executed: true });
    const after = await rows("transactions", { user_id: user.userId });
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: parent.id, amount_minor: TOTAL, merchant: "Swiggy Instamart" });
    expect(after[0].occurred_at).toBe(parent.occurred_at);
    expect(await rows("transaction_items", { transaction_id: parent.id, deleted_at: null } as never).catch(() => rows("transaction_items", { transaction_id: parent.id }))).toHaveLength(8);
    const [card] = await rows("accounts", { id: cardId });
    expect(Number(card.credit_used_minor)).toBe(TOTAL);
  });

  it("web approval path still works for non-MCP Spensa confirmation (regression guard)", async () => {
    const { user, mcp, cardId, categoryId, id } = await scenario();
    await approveOrThrow(user, id);
    const parent = await verify(user.userId, cardId, categoryId);
    expect((await approveInWeb(user, id)).ok).toBe(false);
    await verify(user.userId, cardId, categoryId);
    const persisted = await mcp.call("getTransaction", { transactionId: parent.id });
    expect(persisted.isError).toBe(false);
  });
});
