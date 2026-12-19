import { describe, expect, it, vi } from "vitest";
import type { AuthContext } from "@spencare/domain-application";
import { extractReceiptFromImage, normalizeReceiptItems, ReceiptExtractionBlockedError } from "./receiptExtraction.js";

const { createMessage } = vi.hoisted(() => ({ createMessage: vi.fn() }));
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = { create: createMessage };
  },
}));
vi.mock("@spencare/domain-core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@spencare/domain-core")>();
  // Default: the real scanner. Individual tests override it to throw.
  return { ...actual, containsSecret: vi.fn(actual.containsSecret) };
});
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


describe("receipt extraction payload shape", () => {
  it("sends raster images as an image block", async () => {
    createMessage.mockClear();
    createMessage.mockResolvedValue({ content: [{ type: "text", text: JSON.stringify({ documentKind: "receipt", confidence: "high", items: [] }) }] });
    await extractReceiptFromImage({ serviceRoleSupabase: {}, userId: "user" } as AuthContext, "aW1n", "image/png");
    expect(createMessage).toHaveBeenCalledWith(expect.objectContaining({
      messages: [expect.objectContaining({ content: expect.arrayContaining([
        { type: "image", source: { type: "base64", media_type: "image/png", data: "aW1n" } },
      ]) })],
    }));
  });

  it("tolerates malformed base64 without throwing or leaking", async () => {
    createMessage.mockClear();
    createMessage.mockResolvedValue({ content: [{ type: "text", text: JSON.stringify({ documentKind: "receipt", confidence: "low", items: [] }) }] });
    await expect(extractReceiptFromImage({ serviceRoleSupabase: {}, userId: "user" } as AuthContext, "!!!not-base64!!!", "application/pdf")).resolves.toBeDefined();
    expect(createMessage).toHaveBeenCalledTimes(1);
  });
});

describe("D4 mandatory-security scan -- binary encodings", () => {
  const SECRET = ["sk", "-ant-", "A1b2C3d4E5".repeat(4)].join("");
  it("blocks a UTF-16LE text layer", async () => {
    createMessage.mockClear();
    const data = Buffer.from(`key ${SECRET}`, "utf16le").toString("base64");
    await expect(extractReceiptFromImage({ serviceRoleSupabase: {}, userId: "user" } as AuthContext, data, "application/pdf")).rejects.toThrow();
    expect(createMessage).not.toHaveBeenCalled();
  });
});

describe("D4 mandatory-security scan at the receipt-extraction provider boundary", () => {
  // Synthetic credential, assembled at runtime: this file contains no literal secret.
  const SECRET = ["sk", "-ant-", "A1b2C3d4E5".repeat(4)].join("");
  const ctx = { serviceRoleSupabase: {}, userId: "user" } as AuthContext;

  it.each(["application/pdf", "image/png"] as const)("blocks a %s whose decoded payload contains a credential, before the SDK call", async (mime) => {
    createMessage.mockClear();
    const data = Buffer.from(`document text\nprovider key ${SECRET}\nmore text`).toString("base64");
    await expect(extractReceiptFromImage(ctx, data, mime)).rejects.toBeInstanceOf(ReceiptExtractionBlockedError);
    expect(createMessage).not.toHaveBeenCalled();
  });

  it("the block message never contains the matched value", async () => {
    createMessage.mockClear();
    const data = Buffer.from(`provider key ${SECRET}`).toString("base64");
    const error = await extractReceiptFromImage(ctx, data, "application/pdf").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ReceiptExtractionBlockedError);
    const message = (error as Error).message;
    expect(message).not.toContain(SECRET);
    expect(message).not.toContain(SECRET.slice(10));
  });
});

describe("D4 scanner failure is fail-closed at the receipt-extraction boundary", () => {
  it("blocks the provider call and returns the safe application error when the scanner throws", async () => {
    createMessage.mockClear();
    const core = await import("@spencare/domain-core");
    vi.mocked(core.containsSecret).mockImplementationOnce(() => { throw new Error("scanner boom: error-text-marker"); });
    const data = Buffer.from("ordinary receipt text").toString("base64");
    const error = await extractReceiptFromImage({ serviceRoleSupabase: {}, userId: "user" } as AuthContext, data, "application/pdf").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ReceiptExtractionBlockedError);
    expect(createMessage).not.toHaveBeenCalled();
    expect((error as Error).message).not.toContain("scanner boom");
    expect((error as Error).message).not.toContain("error-text-marker");
    expect((error as Error).message).not.toContain("ordinary receipt text");
  });
});
