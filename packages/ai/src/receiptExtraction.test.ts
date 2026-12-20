import { describe, expect, it, vi } from "vitest";
import type { AuthContext } from "@spencare/domain-application";
import {
  extractReceiptFromImage,
  normalizeReceiptItems,
  ReceiptExtractionPrivacyModeError,
  ReceiptExtractionUnsupportedDocumentError,
} from "./receiptExtraction.js";
import { ProviderBoundaryBlockedError, ProviderRequestFailureError } from "./providerRequest.js";

// COMPILE-TIME contract (SEC-14 Pass 5): the Privacy Mode policy is not
// optional -- omitting it must be a type error. Never executed; `tsc` fails if
// the @ts-expect-error stops being justified (i.e. if a default reappears).
function compileTimeOnly(ctx: AuthContext): Promise<unknown> {
  // @ts-expect-error -- omitting the Privacy Mode policy must be a type error.
  return extractReceiptFromImage(ctx, "cGRm", "application/pdf");
}
void compileTimeOnly;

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
      "cGRm", "application/pdf", { privacyModeEnabled: false });
    expect(createMessage).toHaveBeenCalledWith(expect.objectContaining({
      messages: [expect.objectContaining({ content: expect.arrayContaining([
        { type: "document", source: { type: "base64", media_type: "application/pdf", data: "cGRm" } },
      ]) })],
    }));
    expect(result.items).toEqual([{ name: "Milk", brand: null, amountMinor: 6000, categorySuggestion: "Groceries" }]);
  });

  it("rejects an unsupported document type at runtime instead of asserting the union", async () => {
    createMessage.mockClear();
    await expect(
      extractReceiptFromImage(
        { serviceRoleSupabase: {}, userId: "user" } as AuthContext,
        "cGRm",
        "text/plain" as never,
        { privacyModeEnabled: false },
      ),
    ).rejects.toBeInstanceOf(ReceiptExtractionUnsupportedDocumentError);
    expect(createMessage).not.toHaveBeenCalled();
  });

  it("an empty provider response yields the safe default extraction, never a fabricated result", async () => {
    createMessage.mockResolvedValue({ content: [] });
    const result = await extractReceiptFromImage(
      { serviceRoleSupabase: {}, userId: "user" } as AuthContext,
      "cGRm",
      "application/pdf",
      { privacyModeEnabled: false },
    );
    expect(result).toMatchObject({ documentKind: "unknown", merchantName: null, amountMinor: null, rawText: null, items: [] });
  });

  it("9. Privacy Mode refuses document transmission before any provider call", async () => {
    createMessage.mockClear();
    await expect(
      extractReceiptFromImage(
        { serviceRoleSupabase: {}, userId: "user" } as AuthContext,
        "cGRm",
        "application/pdf",
        { privacyModeEnabled: true },
      ),
    ).rejects.toBeInstanceOf(ReceiptExtractionPrivacyModeError);
    expect(createMessage).not.toHaveBeenCalled();
  });

  it("fails closed at runtime when the policy is missing -- no default meaning 'disabled'", async () => {
    createMessage.mockClear();
    await expect(
      extractReceiptFromImage(
        { serviceRoleSupabase: {}, userId: "user" } as AuthContext,
        "cGRm",
        "application/pdf",
        undefined as never,
      ),
    ).rejects.toBeInstanceOf(ReceiptExtractionPrivacyModeError);
    expect(createMessage).not.toHaveBeenCalled();
  });

  it("normalizes unknown provider failures to a stable typed error with no raw details", async () => {
    createMessage.mockRejectedValue(new Error("boom sk-live-SUPER-SECRET user@example.com ₹99,999"));
    let thrown: Error | undefined;
    try {
      await extractReceiptFromImage(
        { serviceRoleSupabase: {}, userId: "user" } as AuthContext,
        "cGRm",
        "application/pdf",
        { privacyModeEnabled: false },
      );
    } catch (caught) {
      thrown = caught as Error;
    }
    expect(thrown).toBeInstanceOf(ProviderRequestFailureError);
    for (const fragment of ["sk-live-SUPER-SECRET", "user@example.com", "99,999"]) {
      expect(`${thrown?.message} ${thrown?.stack ?? ""}`).not.toContain(fragment);
    }
  });

  it("10. extraction proceeds when Privacy Mode is off", async () => {
    createMessage.mockClear();
    createMessage.mockResolvedValue({
      content: [{ type: "text", text: JSON.stringify({ merchantName: "Shop", confidence: "high" }) }],
    });
    const result = await extractReceiptFromImage(
      { serviceRoleSupabase: {}, userId: "user" } as AuthContext,
      "cGRm",
      "application/pdf",
      { privacyModeEnabled: false },
    );
    expect(createMessage).toHaveBeenCalledTimes(1);
    expect(result.merchantName).toBe("Shop");
  });

  it("classifies extracted text before it leaves the extraction boundary", async () => {
    createMessage.mockResolvedValue({
      content: [{ type: "text", text: JSON.stringify({
        documentKind: "receipt",
        merchantName: "Shop user@example.com",
        rawText: "card 4111 1111 1111 1111",
        items: [{ name: "Milk", amountMinor: 6000 }],
      }) }],
    });
    const result = await extractReceiptFromImage(
      { serviceRoleSupabase: {}, userId: "user" } as AuthContext,
      "cGRm",
      "application/pdf",
      { privacyModeEnabled: false },
    );
    expect(result.merchantName).not.toContain("user@example.com");
    expect(result.rawText).not.toContain("4111");
    // Numeric fields are validated separately and stay usable.
    expect(result.items[0]!.amountMinor).toBe(6000);
  });

  it("a boundary block while normalizing items propagates instead of downgrading to the fallback", async () => {
    createMessage.mockResolvedValue({
      content: [{ type: "text", text: JSON.stringify({
        documentKind: "receipt",
        items: [{ name: "A".repeat(200_001), amountMinor: 100 }],
      }) }],
    });
    await expect(
      extractReceiptFromImage(
        { serviceRoleSupabase: {}, userId: "user" } as AuthContext,
        "cGRm",
        "application/pdf",
        { privacyModeEnabled: false },
      ),
    ).rejects.toBeInstanceOf(ProviderBoundaryBlockedError);
  });

  it("never exposes statement entries as purchase items", async () => {
    createMessage.mockResolvedValue({
      content: [{ type: "text", text: JSON.stringify({
        documentKind: "statement",
        items: [{ name: "Bank ledger row", amountMinor: 6000 }],
      }) }],
    });
    const result = await extractReceiptFromImage({ serviceRoleSupabase: {}, userId: "user" } as AuthContext,
      "cGRm", "application/pdf", { privacyModeEnabled: false });
    expect(result).toMatchObject({ documentKind: "statement", items: [] });
  });
});
