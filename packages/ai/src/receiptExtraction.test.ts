import { describe, expect, it, vi } from "vitest";
import type { AuthContext } from "@spencare/domain-application";
import { extractReceiptFromImage, normalizeReceiptItems } from "./receiptExtraction.js";

const { createMessage } = vi.hoisted(() => ({ createMessage: vi.fn() }));
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = { create: createMessage };
  },
}));
vi.mock("@spencare/domain-infra", async (importOriginal) => ({
  ...await importOriginal<typeof import("@spencare/domain-infra")>(),
  getActiveEncryptedCredential: vi.fn().mockResolvedValue({ provider: "anthropic", encryptedApiKey: "encrypted" }),
  decryptSecret: vi.fn().mockReturnValue("test-key"),
}));

describe("receipt item candidates", () => {
  it("preserves product, brand, integer amounts and uncertain values without inventing data", () => {
    expect(normalizeReceiptItems([
      { name: "Milk", brand: "Amul", amountMinor: 6000, categorySuggestion: "Groceries" },
      { name: "Biscuits", brand: null, amountMinor: null, categorySuggestion: null },
      { name: "Tomatoes", amountMinor: 4000.5 },
    ])).toEqual([
      { name: "Milk", brand: "Amul", amountMinor: 6000, categorySuggestion: "Groceries" },
      { name: "Biscuits", brand: null, amountMinor: null, categorySuggestion: null },
      { name: "Tomatoes", brand: null, amountMinor: null, categorySuggestion: null },
    ]);
  });

  it("returns no fabricated breakdown when none is supplied", () => {
    expect(normalizeReceiptItems(undefined)).toEqual([]);
    expect(normalizeReceiptItems([{ name: null, amountMinor: null }, "invalid"])).toEqual([]);
  });
});

describe("receipt document extraction", () => {
  it("passes PDF content as a document and retains the unverified items", async () => {
    createMessage.mockResolvedValue({
      content: [{ type: "text", text: JSON.stringify({
        documentKind: "receipt", merchantName: "Instamart", amountMinor: 6000, currency: "INR", confidence: "medium",
        items: [{ name: "Milk", amountMinor: 6000, categorySuggestion: "Groceries" }],
      }) }],
    });
    const result = await extractReceiptFromImage({ serviceRoleSupabase: {}, userId: "user" } as AuthContext,
      "cGRm", "application/pdf");
    expect(createMessage).toHaveBeenCalledWith(expect.objectContaining({
      messages: [expect.objectContaining({ content: expect.arrayContaining([
        { type: "document", source: { type: "base64", media_type: "application/pdf", data: "cGRm" } },
      ]) })],
    }));
    expect(result.items).toEqual([{ name: "Milk", brand: null, amountMinor: 6000, categorySuggestion: "Groceries" }]);
  });

  it("never exposes statement entries as purchase items", async () => {
    createMessage.mockResolvedValue({
      content: [{ type: "text", text: JSON.stringify({
        documentKind: "statement",
        items: [{ name: "Bank ledger row", amountMinor: 6000 }],
      }) }],
    });
    const result = await extractReceiptFromImage({ serviceRoleSupabase: {}, userId: "user" } as AuthContext,
      "cGRm", "application/pdf");
    expect(result).toMatchObject({ documentKind: "statement", items: [] });
  });
});
