import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthContext } from "@spencare/domain-application";
import { WRITE_TOOLS } from "./writeTools.js";

const { propose, accounts, categories } = vi.hoisted(() => ({
  propose: vi.fn(), accounts: vi.fn(), categories: vi.fn(),
}));
vi.mock("@spencare/domain-application", async (importOriginal) => ({
  ...await importOriginal<typeof import("@spencare/domain-application")>(),
  listAccounts: accounts,
  listCategories: categories,
  proposeCommand: propose,
}));

const accountId = "10000000-0000-4000-8000-000000000001";
const categoryId = "20000000-0000-4000-8000-000000000001";
const tool = WRITE_TOOLS.find((t) => t.definition.name === "proposeAddItemizedExpense")!;
const ctx = {} as AuthContext;
const input = {
  accountId, amountMinor: 10000, merchant: "Instamart", occurredAt: "2026-12-01",
  items: [
    { name: "Milk", amountMinor: 6000, categoryId },
    { name: "Tomatoes", amountMinor: 4000, categoryId },
  ],
};

describe("Spensa itemized proposals", () => {
  // Every test configures its own mock state: relying on a previous test's
  // setup made the file order-dependent (a cold/shuffled import order failed).
  beforeEach(() => {
    accounts.mockResolvedValue([{ id: accountId, name: "Bank", currency: "INR" }]);
    categories.mockResolvedValue([{ id: categoryId, name: "Groceries" }]);
    propose.mockReset();
  });

  it("validates the published tool shape and creates only a pending proposal", async () => {
    propose.mockResolvedValue({ confirmationId: "proposal" });
    await tool.execute({ ctx, privacyModeEnabled: false }, input);
    expect(propose).toHaveBeenCalledWith(ctx, "spensa", "createItemizedTransaction",
      expect.objectContaining({ kind: "expense", items: input.items, amountMinor: 10000 }),
      expect.objectContaining({ fields: expect.arrayContaining([
        expect.objectContaining({ label: "1. Milk", value: expect.stringContaining("Groceries") }),
        expect.objectContaining({ label: "Total" }),
      ]) }));
  });

  it("rejects mismatched totals and unknown categories before proposing", async () => {
    await expect(tool.execute({ ctx, privacyModeEnabled: false }, { ...input, amountMinor: 11000 })).rejects.toThrow();
    categories.mockResolvedValue([]);
    await expect(tool.execute({ ctx, privacyModeEnabled: false }, input)).rejects.toThrow(/category/i);
    expect(propose).not.toHaveBeenCalled();
  });
});
