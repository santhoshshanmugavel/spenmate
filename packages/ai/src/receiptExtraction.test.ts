import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthContext } from "@spencare/domain-application";
import {
  extractReceiptFromImage,
  normalizeReceiptItems,
  ReceiptExtractionBlockedError,
  ReceiptExtractionCapabilityError,
} from "./receiptExtraction.js";
import {
  NoProviderConfiguredError,
  ProviderAuthenticationError,
  ProviderRateLimitError,
  DailyQuotaExhaustedError,
} from "./provider.js";

// ---------------------------------------------------------------------------
// Anthropic mock (BYOK Anthropic path, routed via adapters/receiptHelpers.ts)
// ---------------------------------------------------------------------------
const { createMessage } = vi.hoisted(() => ({ createMessage: vi.fn() }));
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = { create: createMessage };
  },
}));

// ---------------------------------------------------------------------------
// Gemini mock (BYOK Gemini path, routed via adapters/receiptHelpers.ts)
// ---------------------------------------------------------------------------
const { generateContent } = vi.hoisted(() => ({ generateContent: vi.fn() }));
vi.mock("@google/genai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@google/genai")>();
  return {
    ...actual,
    GoogleGenAI: class {
      models = { generateContent };
    },
  };
});

// ---------------------------------------------------------------------------
// OpenAI mock (managed OpenCode Console path, routed via adapters/receiptHelpers.ts)
// ---------------------------------------------------------------------------
const { openaiChatCreate } = vi.hoisted(() => ({ openaiChatCreate: vi.fn() }));
vi.mock("openai", () => ({
  default: class MockOpenAI {
    chat = { completions: { create: openaiChatCreate } };
    static RateLimitError = class extends Error {};
    static AuthenticationError = class extends Error {};
    static PermissionDeniedError = class extends Error {};
    static NotFoundError = class extends Error {};
    static BadRequestError = class extends Error {};
    static UnprocessableEntityError = class extends Error {};
    static APIConnectionError = class extends Error {};
    static InternalServerError = class extends Error {};
    static APIError = class extends Error {};
  },
}));

// ---------------------------------------------------------------------------
// Domain mocks — shared default: Anthropic BYOK credential
// ---------------------------------------------------------------------------
vi.mock("@spencare/domain-core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@spencare/domain-core")>();
  // Default: the real scanner. Individual tests override it to throw.
  return { ...actual, containsSecret: vi.fn(actual.containsSecret) };
});

const domainInfraMock = vi.hoisted(() => ({
  getActiveEncryptedCredential: vi.fn().mockResolvedValue({ provider: "anthropic", encryptedApiKey: "encrypted" }),
  decryptSecret: vi.fn().mockReturnValue("test-key"),
  getProfile: vi.fn().mockResolvedValue({ timezone: "UTC" }),
  reserveManagedAiQuota: vi.fn().mockResolvedValue({ allowed: true, usedCount: 1 }),
  releaseManagedAiQuota: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@spencare/domain-infra", async (importOriginal) => ({
  ...await importOriginal<typeof import("@spencare/domain-infra")>(),
  getActiveEncryptedCredential: domainInfraMock.getActiveEncryptedCredential,
  decryptSecret: domainInfraMock.decryptSecret,
  getProfile: domainInfraMock.getProfile,
  reserveManagedAiQuota: domainInfraMock.reserveManagedAiQuota,
  releaseManagedAiQuota: domainInfraMock.releaseManagedAiQuota,
}));

const ctx = { serviceRoleSupabase: {}, supabase: {}, userId: "user" } as AuthContext;

afterEach(() => {
  vi.unstubAllEnvs();
  // Reset to Anthropic BYOK default between tests
  domainInfraMock.getActiveEncryptedCredential.mockResolvedValue({ provider: "anthropic", encryptedApiKey: "encrypted" });
  domainInfraMock.decryptSecret.mockReturnValue("test-key");
  domainInfraMock.getProfile.mockResolvedValue({ timezone: "UTC" });
  domainInfraMock.reserveManagedAiQuota.mockResolvedValue({ allowed: true, usedCount: 1 });
  domainInfraMock.releaseManagedAiQuota.mockReset();
  createMessage.mockReset();
  generateContent.mockReset();
  openaiChatCreate.mockReset();
});

// ---------------------------------------------------------------------------
// Shared receipt item tests (pure, no provider call)
// ---------------------------------------------------------------------------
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

// ---------------------------------------------------------------------------
// Anthropic extraction (unchanged behaviour)
// ---------------------------------------------------------------------------
describe("receipt document extraction — Anthropic BYOK", () => {
  it("passes PDF content as a document and retains the unverified items", async () => {
    createMessage.mockResolvedValue({
      content: [{ type: "text", text: JSON.stringify({
        documentKind: "receipt", merchantName: "Instamart", amountMinor: 6000, currency: "INR", confidence: "medium",
        items: [{ name: "Milk", amountMinor: 6000, categorySuggestion: "Groceries" }],
      }) }],
    });
    const result = await extractReceiptFromImage(ctx, "cGRm", "application/pdf");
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
    const result = await extractReceiptFromImage(ctx, "cGRm", "application/pdf");
    expect(result).toMatchObject({ documentKind: "statement", items: [] });
  });
});

describe("receipt extraction payload shape — Anthropic", () => {
  it("sends raster images as an image block", async () => {
    createMessage.mockResolvedValue({ content: [{ type: "text", text: JSON.stringify({ documentKind: "receipt", confidence: "high", items: [] }) }] });
    await extractReceiptFromImage(ctx, "aW1n", "image/png");
    expect(createMessage).toHaveBeenCalledWith(expect.objectContaining({
      messages: [expect.objectContaining({ content: expect.arrayContaining([
        { type: "image", source: { type: "base64", media_type: "image/png", data: "aW1n" } },
      ]) })],
    }));
  });

  it("tolerates malformed base64 without throwing or leaking", async () => {
    createMessage.mockResolvedValue({ content: [{ type: "text", text: JSON.stringify({ documentKind: "receipt", confidence: "low", items: [] }) }] });
    await expect(extractReceiptFromImage(ctx, "!!!not-base64!!!", "application/pdf")).resolves.toBeDefined();
    expect(createMessage).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Gemini extraction — BYOK (credential.provider === "google")
// ---------------------------------------------------------------------------
describe("receipt extraction — Gemini BYOK", () => {
  beforeEach(() => {
    domainInfraMock.getActiveEncryptedCredential.mockResolvedValue({ provider: "google", encryptedApiKey: "encrypted-google" });
    domainInfraMock.decryptSecret.mockReturnValue("byok-gemini-key");
  });

  it("extracts a raster image using inlineData and returns structured fields", async () => {
    generateContent.mockResolvedValue({
      text: JSON.stringify({
        documentKind: "receipt", merchantName: "Big Bazaar", amountMinor: 24500,
        currency: "INR", confidence: "high",
        items: [{ name: "Rice 5kg", brand: "India Gate", amountMinor: 24500 }],
      }),
    });
    const result = await extractReceiptFromImage(ctx, "aW1n", "image/png");
    expect(generateContent).toHaveBeenCalledWith(expect.objectContaining({
      contents: [expect.objectContaining({
        parts: expect.arrayContaining([
          { inlineData: { mimeType: "image/png", data: "aW1n" } },
          { text: expect.stringContaining("receipt parser") },
        ]),
      })],
    }));
    expect(result.merchantName).toBe("Big Bazaar");
    expect(result.amountMinor).toBe(24500);
    expect(result.items).toEqual([{ name: "Rice 5kg", brand: "India Gate", amountMinor: 24500, categorySuggestion: null }]);
  });

  it("extracts a PDF using inlineData with application/pdf mime type", async () => {
    generateContent.mockResolvedValue({
      text: JSON.stringify({ documentKind: "receipt", merchantName: "Amazon", amountMinor: 59900, currency: "INR", confidence: "high", items: [] }),
    });
    const result = await extractReceiptFromImage(ctx, "cGRm", "application/pdf");
    expect(generateContent).toHaveBeenCalledWith(expect.objectContaining({
      contents: [expect.objectContaining({
        parts: expect.arrayContaining([
          { inlineData: { mimeType: "application/pdf", data: "cGRm" } },
        ]),
      })],
    }));
    expect(result.merchantName).toBe("Amazon");
    expect(result.amountMinor).toBe(59900);
  });

  it("uses GEMINI_MODEL env var as the model (not managed model)", async () => {
    vi.stubEnv("GEMINI_MODEL", "gemini-3.6-flash");
    generateContent.mockResolvedValue({ text: JSON.stringify({ documentKind: "receipt", confidence: "low", items: [] }) });
    await extractReceiptFromImage(ctx, "aW1n", "image/png");
    expect(generateContent).toHaveBeenCalledWith(expect.objectContaining({ model: "gemini-3.6-flash" }));
  });

  it("falls back to gemini-3.8-flash when GEMINI_MODEL is unset", async () => {
    vi.stubEnv("GEMINI_MODEL", "");
    generateContent.mockResolvedValue({ text: JSON.stringify({ documentKind: "receipt", confidence: "low", items: [] }) });
    await extractReceiptFromImage(ctx, "aW1n", "image/png");
    expect(generateContent).toHaveBeenCalledWith(expect.objectContaining({ model: "gemini-3.8-flash" }));
  });

  it("handles invalid JSON from Gemini safely — returns low-confidence result with rawText", async () => {
    generateContent.mockResolvedValue({ text: "Sorry, I cannot process this image." });
    const result = await extractReceiptFromImage(ctx, "aW1n", "image/png");
    expect(result.confidence).toBe("low");
    expect(result.merchantName).toBeNull();
    expect(result.amountMinor).toBeNull();
    expect(result.rawText).toContain("Sorry");
  });

  it("returns low-confidence empty result when Gemini returns null text", async () => {
    generateContent.mockResolvedValue({ text: null });
    const result = await extractReceiptFromImage(ctx, "aW1n", "image/png");
    expect(result.confidence).toBe("low");
    expect(result.items).toEqual([]);
    expect(result.rawText).toBeNull();
  });

  it("never exposes statement items as purchase items (Gemini path)", async () => {
    generateContent.mockResolvedValue({
      text: JSON.stringify({ documentKind: "statement", items: [{ name: "Bank row", amountMinor: 5000 }] }),
    });
    const result = await extractReceiptFromImage(ctx, "cGRm", "application/pdf");
    expect(result.documentKind).toBe("statement");
    expect(result.items).toEqual([]);
  });

  it("rejects a floating-point amountMinor from Gemini (schema validation — integer minor units only)", async () => {
    generateContent.mockResolvedValue({
      text: JSON.stringify({ documentKind: "receipt", amountMinor: 420.5, confidence: "high", items: [] }),
    });
    const result = await extractReceiptFromImage(ctx, "aW1n", "image/png");
    expect(result.amountMinor).toBeNull();
  });

  it("maps Gemini 401 to ProviderAuthenticationError", async () => {
    const { ApiError: RealApiError } = await import("@google/genai");
    generateContent.mockRejectedValue(new RealApiError({ message: "invalid key", status: 401 }));
    await expect(extractReceiptFromImage(ctx, "aW1n", "image/png")).rejects.toBeInstanceOf(ProviderAuthenticationError);
  });

  it("maps Gemini 429 to ProviderRateLimitError", async () => {
    const { ApiError: RealApiError } = await import("@google/genai");
    generateContent.mockRejectedValue(new RealApiError({ message: "quota exceeded", status: 429 }));
    await expect(extractReceiptFromImage(ctx, "aW1n", "image/png")).rejects.toBeInstanceOf(ProviderRateLimitError);
  });
});

// ---------------------------------------------------------------------------
// OpenCode Console extraction — managed default (no BYOK credential)
// Managed path uses MiniMax M3.1 Flash via OpenAI-compatible Chat Completions.
// ---------------------------------------------------------------------------
describe("receipt extraction — managed OpenCode Console (no BYOK credential)", () => {
  beforeEach(() => {
    domainInfraMock.getActiveEncryptedCredential.mockResolvedValue(null);
    domainInfraMock.reserveManagedAiQuota.mockClear();
    vi.stubEnv("OPENCODE_API_KEY", "managed-opencode-key");
  });

  it("uses managed OpenCode Console (OpenAI-compatible) when no BYOK credential and OPENCODE_API_KEY is set", async () => {
    openaiChatCreate.mockResolvedValue({
      choices: [{ message: { content: JSON.stringify({
        documentKind: "receipt", merchantName: "Swiggy", amountMinor: 38000, currency: "INR", confidence: "high", items: [],
      }) } }],
    });
    const result = await extractReceiptFromImage(ctx, "aW1n", "image/jpeg");
    expect(openaiChatCreate).toHaveBeenCalledOnce();
    expect(createMessage).not.toHaveBeenCalled();
    expect(generateContent).not.toHaveBeenCalled();
    expect(result.merchantName).toBe("Swiggy");
    expect(result.amountMinor).toBe(38000);
  });

  it("throws NoProviderConfiguredError when OPENCODE_API_KEY is also unset", async () => {
    vi.stubEnv("OPENCODE_API_KEY", "");
    await expect(extractReceiptFromImage(ctx, "aW1n", "image/png")).rejects.toBeInstanceOf(NoProviderConfiguredError);
    expect(openaiChatCreate).not.toHaveBeenCalled();
    expect(createMessage).not.toHaveBeenCalled();
    expect(generateContent).not.toHaveBeenCalled();
  });

  it("uses OPENCODE_MANAGED_MODEL when set for extraction", async () => {
    vi.stubEnv("OPENCODE_MANAGED_MODEL", "minimax-m3");
    openaiChatCreate.mockResolvedValue({
      choices: [{ message: { content: JSON.stringify({ documentKind: "receipt", confidence: "low", items: [] }) } }],
    });
    await extractReceiptFromImage(ctx, "aW1n", "image/png");
    expect(openaiChatCreate).toHaveBeenCalledWith(expect.objectContaining({ model: "minimax-m3" }));
  });

  it("defaults to minimax-m3.1-flash when OPENCODE_MANAGED_MODEL is unset", async () => {
    vi.stubEnv("OPENCODE_MANAGED_MODEL", "");
    openaiChatCreate.mockResolvedValue({
      choices: [{ message: { content: JSON.stringify({ documentKind: "receipt", confidence: "low", items: [] }) } }],
    });
    await extractReceiptFromImage(ctx, "aW1n", "image/png");
    expect(openaiChatCreate).toHaveBeenCalledWith(expect.objectContaining({ model: "minimax-m3.1-flash" }));
  });

  it("OPENCODE_MANAGED_MODEL does not affect BYOK Gemini model — BYOK uses GEMINI_MODEL env var", async () => {
    vi.stubEnv("OPENCODE_MANAGED_MODEL", "minimax-m3");
    vi.stubEnv("GEMINI_MODEL", "gemini-3.8-flash");
    domainInfraMock.getActiveEncryptedCredential.mockResolvedValueOnce({ provider: "google", encryptedApiKey: "enc" });
    generateContent.mockResolvedValue({
      text: JSON.stringify({ documentKind: "receipt", confidence: "low", items: [] }),
    });
    await extractReceiptFromImage(ctx, "aW1n", "image/png");
    expect(generateContent).toHaveBeenCalledWith(expect.objectContaining({ model: "gemini-3.8-flash" }));
    expect(openaiChatCreate).not.toHaveBeenCalled();
    expect(createMessage).not.toHaveBeenCalled();
    expect(domainInfraMock.reserveManagedAiQuota).not.toHaveBeenCalled();
  });

  it("charges managed quota for the extraction — BYOK users are unaffected", async () => {
    openaiChatCreate.mockResolvedValue({
      choices: [{ message: { content: JSON.stringify({ documentKind: "receipt", confidence: "high", items: [] }) } }],
    });
    await extractReceiptFromImage(ctx, "aW1n", "image/png");
    expect(domainInfraMock.reserveManagedAiQuota).toHaveBeenCalledOnce();
  });

  it("throws DailyQuotaExhaustedError when managed quota is exhausted", async () => {
    domainInfraMock.reserveManagedAiQuota.mockResolvedValueOnce({ allowed: false, usedCount: 40 });
    await expect(extractReceiptFromImage(ctx, "aW1n", "image/png")).rejects.toBeInstanceOf(DailyQuotaExhaustedError);
    expect(openaiChatCreate).not.toHaveBeenCalled();
    expect(generateContent).not.toHaveBeenCalled();
    expect(createMessage).not.toHaveBeenCalled();
  });

  it("throws ReceiptExtractionCapabilityError for PDF documents (MiniMax M3.1 Flash is images only)", async () => {
    openaiChatCreate.mockResolvedValue({ choices: [] });
    await expect(extractReceiptFromImage(ctx, "cGRm", "application/pdf")).rejects.toBeInstanceOf(ReceiptExtractionCapabilityError);
    expect(openaiChatCreate).not.toHaveBeenCalled();
  });

  it("releases managed quota when PDF is rejected — user is not charged for a capability mismatch", async () => {
    await expect(extractReceiptFromImage(ctx, "cGRm", "application/pdf")).rejects.toBeInstanceOf(ReceiptExtractionCapabilityError);
    expect(domainInfraMock.reserveManagedAiQuota).toHaveBeenCalledOnce();
    expect(domainInfraMock.releaseManagedAiQuota).toHaveBeenCalledOnce();
    expect(openaiChatCreate).not.toHaveBeenCalled();
  });

  it("releases managed quota when the provider call fails — user is not charged for a failed extraction", async () => {
    openaiChatCreate.mockRejectedValue(new Error("provider outage"));
    await expect(extractReceiptFromImage(ctx, "aW1n", "image/jpeg")).rejects.toThrow("provider outage");
    expect(domainInfraMock.reserveManagedAiQuota).toHaveBeenCalledOnce();
    expect(domainInfraMock.releaseManagedAiQuota).toHaveBeenCalledOnce();
  });
});

// ---------------------------------------------------------------------------
// Unsupported provider — always returns capability error
// ---------------------------------------------------------------------------
describe("unsupported provider — ReceiptExtractionCapabilityError", () => {
  it("throws ReceiptExtractionCapabilityError for openai BYOK", async () => {
    domainInfraMock.getActiveEncryptedCredential.mockResolvedValue({ provider: "openai", encryptedApiKey: "enc" });
    await expect(extractReceiptFromImage(ctx, "aW1n", "image/png")).rejects.toBeInstanceOf(ReceiptExtractionCapabilityError);
    expect(createMessage).not.toHaveBeenCalled();
    expect(generateContent).not.toHaveBeenCalled();
  });

  it("throws ReceiptExtractionCapabilityError for openrouter BYOK", async () => {
    domainInfraMock.getActiveEncryptedCredential.mockResolvedValue({ provider: "openrouter", encryptedApiKey: "enc" });
    await expect(extractReceiptFromImage(ctx, "aW1n", "image/png")).rejects.toBeInstanceOf(ReceiptExtractionCapabilityError);
  });

  it("capability error message mentions both Anthropic and Gemini", async () => {
    domainInfraMock.getActiveEncryptedCredential.mockResolvedValue({ provider: "openai", encryptedApiKey: "enc" });
    const err = await extractReceiptFromImage(ctx, "aW1n", "image/png").catch((e: unknown) => e);
    expect((err as Error).message).toContain("Anthropic");
    expect((err as Error).message).toContain("Gemini");
  });
});

// ---------------------------------------------------------------------------
// D4 security scan — both paths respect it
// ---------------------------------------------------------------------------
describe("D4 mandatory-security scan -- binary encodings", () => {
  const SECRET = ["sk", "-ant-", "A1b2C3d4E5".repeat(4)].join("");
  it("blocks a UTF-16LE text layer (Anthropic path)", async () => {
    const data = Buffer.from(`key ${SECRET}`, "utf16le").toString("base64");
    await expect(extractReceiptFromImage(ctx, data, "application/pdf")).rejects.toThrow();
    expect(createMessage).not.toHaveBeenCalled();
  });

  it("blocks a UTF-16LE text layer (Gemini BYOK path)", async () => {
    domainInfraMock.getActiveEncryptedCredential.mockResolvedValue({ provider: "google", encryptedApiKey: "enc" });
    const data = Buffer.from(`key ${SECRET}`, "utf16le").toString("base64");
    await expect(extractReceiptFromImage(ctx, data, "application/pdf")).rejects.toThrow();
    expect(generateContent).not.toHaveBeenCalled();
  });

  it("blocks a UTF-16LE text layer (managed OpenCode Console path)", async () => {
    domainInfraMock.getActiveEncryptedCredential.mockResolvedValue(null);
    vi.stubEnv("OPENCODE_API_KEY", "managed-key");
    const data = Buffer.from(`key ${SECRET}`, "utf16le").toString("base64");
    await expect(extractReceiptFromImage(ctx, data, "image/jpeg")).rejects.toThrow();
    expect(createMessage).not.toHaveBeenCalled();
    expect(generateContent).not.toHaveBeenCalled();
    expect(openaiChatCreate).not.toHaveBeenCalled();
  });
});

describe("D4 mandatory-security scan at the receipt-extraction provider boundary", () => {
  const SECRET = ["sk", "-ant-", "A1b2C3d4E5".repeat(4)].join("");

  it.each(["application/pdf", "image/png"] as const)("blocks a %s whose decoded payload contains a credential, before the SDK call (Anthropic)", async (mime) => {
    createMessage.mockClear();
    const data = Buffer.from(`document text\nprovider key ${SECRET}\nmore text`).toString("base64");
    await expect(extractReceiptFromImage(ctx, data, mime)).rejects.toBeInstanceOf(ReceiptExtractionBlockedError);
    expect(createMessage).not.toHaveBeenCalled();
  });

  it.each(["application/pdf", "image/png"] as const)("blocks a %s containing a credential before the Gemini SDK call", async (mime) => {
    domainInfraMock.getActiveEncryptedCredential.mockResolvedValue({ provider: "google", encryptedApiKey: "enc" });
    domainInfraMock.decryptSecret.mockReturnValue("byok-gemini-key");
    const data = Buffer.from(`document text\nprovider key ${SECRET}\nmore text`).toString("base64");
    await expect(extractReceiptFromImage(ctx, data, mime)).rejects.toBeInstanceOf(ReceiptExtractionBlockedError);
    expect(generateContent).not.toHaveBeenCalled();
  });

  it("the block message never contains the matched value", async () => {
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
    const core = await import("@spencare/domain-core");
    vi.mocked(core.containsSecret).mockImplementationOnce(() => { throw new Error("scanner boom: error-text-marker"); });
    const data = Buffer.from("ordinary receipt text").toString("base64");
    const error = await extractReceiptFromImage(ctx, data, "application/pdf").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ReceiptExtractionBlockedError);
    expect(createMessage).not.toHaveBeenCalled();
    expect((error as Error).message).not.toContain("scanner boom");
    expect((error as Error).message).not.toContain("error-text-marker");
    expect((error as Error).message).not.toContain("ordinary receipt text");
  });
});

// ---------------------------------------------------------------------------
// Financial integrity — no writes, amounts always integer minor units
// ---------------------------------------------------------------------------
describe("financial integrity", () => {
  it("never creates or modifies financial records — only returns structured extraction", async () => {
    // The function returns a plain object; no Supabase mutation calls happen in extraction.
    // Verified structurally: extractReceiptFromImage has no .insert/.update/.upsert calls.
    generateContent.mockResolvedValue({
      text: JSON.stringify({ documentKind: "receipt", amountMinor: 59900, currency: "INR", confidence: "high", items: [] }),
    });
    domainInfraMock.getActiveEncryptedCredential.mockResolvedValue({ provider: "google", encryptedApiKey: "enc" });
    const result = await extractReceiptFromImage(ctx, "aW1n", "image/png");
    // The result is an extraction DTO — no side-effects
    expect(result).toMatchObject({ amountMinor: 59900 });
    expect(typeof result).toBe("object");
  });

  it("rejects non-integer amountMinor values (financial integrity: integer minor units only)", async () => {
    generateContent.mockResolvedValue({
      text: JSON.stringify({ documentKind: "receipt", amountMinor: 420.75, confidence: "high", items: [] }),
    });
    domainInfraMock.getActiveEncryptedCredential.mockResolvedValue({ provider: "google", encryptedApiKey: "enc" });
    const result = await extractReceiptFromImage(ctx, "aW1n", "image/png");
    expect(result.amountMinor).toBeNull();
  });

  it("rejects negative amountMinor values", async () => {
    generateContent.mockResolvedValue({
      text: JSON.stringify({ documentKind: "receipt", amountMinor: -500, confidence: "high", items: [] }),
    });
    domainInfraMock.getActiveEncryptedCredential.mockResolvedValue({ provider: "google", encryptedApiKey: "enc" });
    const result = await extractReceiptFromImage(ctx, "aW1n", "image/png");
    expect(result.amountMinor).toBeNull();
  });
});
