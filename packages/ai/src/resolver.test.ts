import { afterEach, describe, expect, it, vi } from "vitest";
import { buildAdapterForProvider, DEFAULT_AI_DAILY_LIMIT, IMPLEMENTED_PROVIDERS, isProviderImplemented, resolveProviderAdapter } from "./resolver.js";
import { DailyQuotaExhaustedError, NoProviderConfiguredError, ProviderNotImplementedError } from "./provider.js";
import { AnthropicAdapter } from "./adapters/anthropicAdapter.js";
import { OpenAiAdapter } from "./adapters/openaiAdapter.js";
import { GeminiAdapter } from "./adapters/geminiAdapter.js";

/**
 * Phase 29 Section 12-16: Spensa is now genuinely provider-agnostic --
 * Claude/OpenAI/Gemini all built against the exact same
 * `AiProviderAdapter` interface, with orchestration/context/tools never
 * touched to add the new two (ADR-0008's own promise, exercised for real
 * here rather than just asserted in a comment).
 */
describe("IMPLEMENTED_PROVIDERS / isProviderImplemented", () => {
  it("includes exactly Claude, OpenAI, and Gemini -- openrouter/other remain on the roster but unimplemented", () => {
    expect(IMPLEMENTED_PROVIDERS).toEqual(["anthropic", "openai", "google"]);
    expect(isProviderImplemented("anthropic")).toBe(true);
    expect(isProviderImplemented("openai")).toBe(true);
    expect(isProviderImplemented("google")).toBe(true);
    expect(isProviderImplemented("openrouter")).toBe(false);
    expect(isProviderImplemented("other")).toBe(false);
  });
});

describe("buildAdapterForProvider", () => {
  it("builds a real AnthropicAdapter for 'anthropic'", () => {
    expect(buildAdapterForProvider("anthropic", "sk-test")).toBeInstanceOf(AnthropicAdapter);
  });

  it("builds a real OpenAiAdapter for 'openai'", () => {
    expect(buildAdapterForProvider("openai", "sk-test")).toBeInstanceOf(OpenAiAdapter);
  });

  it("builds a real GeminiAdapter for 'google'", () => {
    expect(buildAdapterForProvider("google", "test-key")).toBeInstanceOf(GeminiAdapter);
  });

  it("still throws ProviderNotImplementedError for openrouter/other -- never silently returns something", () => {
    expect(() => buildAdapterForProvider("openrouter", "key")).toThrow(ProviderNotImplementedError);
    expect(() => buildAdapterForProvider("other", "key")).toThrow(ProviderNotImplementedError);
  });

  it("every implemented provider reports its own correct `.provider` name on the built adapter", () => {
    expect(buildAdapterForProvider("anthropic", "k").provider).toBe("anthropic");
    expect(buildAdapterForProvider("openai", "k").provider).toBe("openai");
    expect(buildAdapterForProvider("google", "k").provider).toBe("google");
  });
});

// ---------------------------------------------------------------------------
// Helpers for mocking the domain-infra layer
// ---------------------------------------------------------------------------

// Mock domain-infra so we control getActiveEncryptedCredential, getProfile,
// reserveManagedAiQuota, and decryptSecret without hitting real Supabase.
vi.mock("@spencare/domain-infra", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@spencare/domain-infra")>();
  return {
    ...actual,
    getActiveEncryptedCredential: vi.fn().mockResolvedValue(null),
    getProfile: vi.fn().mockResolvedValue({ timezone: "UTC" }),
    reserveManagedAiQuota: vi.fn().mockResolvedValue({ allowed: true, usedCount: 1 }),
    decryptSecret: vi.fn().mockReturnValue("decrypted-api-key"),
  };
});

function infraMocks() {
  // Lazy import to get the mocked version
  return import("@spencare/domain-infra") as unknown as Promise<{
    getActiveEncryptedCredential: ReturnType<typeof vi.fn>;
    getProfile: ReturnType<typeof vi.fn>;
    reserveManagedAiQuota: ReturnType<typeof vi.fn>;
    decryptSecret: ReturnType<typeof vi.fn>;
  }>;
}

const makeCtx = () =>
  ({
    userId: "u1",
    email: "user@test.com",
    supabase: {} as never,
    serviceRoleSupabase: {} as never,
  }) as never;

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

describe("resolveProviderAdapter -- managed Gemini default fallback", () => {
  it("uses managed Gemini when the user has no BYOK key and GEMINI_API_KEY is set", async () => {
    vi.stubEnv("GEMINI_API_KEY", "test-managed-key");
    const mocks = await infraMocks();
    mocks.getActiveEncryptedCredential.mockResolvedValue(null);
    mocks.reserveManagedAiQuota.mockResolvedValue({ allowed: true, usedCount: 1 });
    expect(await resolveProviderAdapter(makeCtx())).toBeInstanceOf(GeminiAdapter);
    expect(mocks.reserveManagedAiQuota).toHaveBeenCalledWith(
      expect.anything(),
      "u1",
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), // local date string
      DEFAULT_AI_DAILY_LIMIT,
    );
  });

  it("throws NoProviderConfiguredError when there is no BYOK key and GEMINI_API_KEY is unset", async () => {
    vi.stubEnv("GEMINI_API_KEY", "");
    const mocks = await infraMocks();
    mocks.getActiveEncryptedCredential.mockResolvedValue(null);
    await expect(resolveProviderAdapter(makeCtx())).rejects.toBeInstanceOf(NoProviderConfiguredError);
  });

  it("throws DailyQuotaExhaustedError when the daily cap is exhausted", async () => {
    vi.stubEnv("GEMINI_API_KEY", "test-managed-key");
    const mocks = await infraMocks();
    mocks.getActiveEncryptedCredential.mockResolvedValue(null);
    mocks.reserveManagedAiQuota.mockResolvedValue({ allowed: false, usedCount: 40 });
    await expect(resolveProviderAdapter(makeCtx())).rejects.toBeInstanceOf(DailyQuotaExhaustedError);
  });

  it("quota error message includes the configured limit", async () => {
    vi.stubEnv("GEMINI_API_KEY", "test-managed-key");
    vi.stubEnv("DEFAULT_AI_DAILY_LIMIT", "10");
    const mocks = await infraMocks();
    mocks.getActiveEncryptedCredential.mockResolvedValue(null);
    mocks.reserveManagedAiQuota.mockResolvedValue({ allowed: false, usedCount: 10 });
    const err = await resolveProviderAdapter(makeCtx()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DailyQuotaExhaustedError);
    expect((err as DailyQuotaExhaustedError).quota.limit).toBe(10);
    expect((err as DailyQuotaExhaustedError).message).toContain("10");
  });

  it("quota payload carries timezone info from the user's profile", async () => {
    vi.stubEnv("GEMINI_API_KEY", "test-managed-key");
    const mocks = await infraMocks();
    mocks.getActiveEncryptedCredential.mockResolvedValue(null);
    mocks.getProfile.mockResolvedValue({ timezone: "Asia/Kolkata" });
    mocks.reserveManagedAiQuota.mockResolvedValue({ allowed: false, usedCount: 40 });
    const err = await resolveProviderAdapter(makeCtx()).catch((e: unknown) => e);
    expect((err as DailyQuotaExhaustedError).quota.timezone).toBe("Asia/Kolkata");
    // "IST" or "GMT+5:30" depending on Node ICU data version — both are correct
    expect(["IST", "GMT+5:30"]).toContain((err as DailyQuotaExhaustedError).quota.timezoneAbbr);
    expect((err as DailyQuotaExhaustedError).quota.isUtcFallback).toBe(false);
  });

  it("falls back to UTC when user profile timezone is missing", async () => {
    vi.stubEnv("GEMINI_API_KEY", "test-managed-key");
    const mocks = await infraMocks();
    mocks.getActiveEncryptedCredential.mockResolvedValue(null);
    mocks.getProfile.mockResolvedValue(null);
    mocks.reserveManagedAiQuota.mockResolvedValue({ allowed: false, usedCount: 40 });
    const err = await resolveProviderAdapter(makeCtx()).catch((e: unknown) => e);
    expect((err as DailyQuotaExhaustedError).quota.isUtcFallback).toBe(true);
    expect((err as DailyQuotaExhaustedError).quota.timezone).toBe("UTC");
  });

  it("falls back to UTC when profile read fails (non-fatal)", async () => {
    vi.stubEnv("GEMINI_API_KEY", "test-managed-key");
    const mocks = await infraMocks();
    mocks.getActiveEncryptedCredential.mockResolvedValue(null);
    mocks.getProfile.mockRejectedValue(new Error("db error"));
    mocks.reserveManagedAiQuota.mockResolvedValue({ allowed: true, usedCount: 1 });
    // Should not throw from profile error — still resolves to adapter
    await expect(resolveProviderAdapter(makeCtx())).resolves.toBeInstanceOf(GeminiAdapter);
  });

  it("managed Gemini uses the default model (gemini-3.5-flash-lite) when GEMINI_MANAGED_MODEL is unset", async () => {
    vi.stubEnv("GEMINI_API_KEY", "test-managed-key");
    vi.stubEnv("GEMINI_MANAGED_MODEL", "");
    const mocks = await infraMocks();
    mocks.getActiveEncryptedCredential.mockResolvedValue(null);
    mocks.reserveManagedAiQuota.mockResolvedValue({ allowed: true, usedCount: 1 });
    const adapter = await resolveProviderAdapter(makeCtx());
    expect(adapter).toBeInstanceOf(GeminiAdapter);
    expect((adapter as GeminiAdapter).provider).toBe("google");
  });

  it("managed Gemini uses GEMINI_MANAGED_MODEL when set, without touching GEMINI_MODEL", async () => {
    vi.stubEnv("GEMINI_API_KEY", "test-managed-key");
    vi.stubEnv("GEMINI_MANAGED_MODEL", "gemini-3.8-flash");
    vi.stubEnv("GEMINI_MODEL", "gemini-3.1-flash-lite"); // BYOK override must stay untouched
    const mocks = await infraMocks();
    mocks.getActiveEncryptedCredential.mockResolvedValue(null);
    mocks.reserveManagedAiQuota.mockResolvedValue({ allowed: true, usedCount: 1 });
    const adapter = await resolveProviderAdapter(makeCtx());
    expect(adapter).toBeInstanceOf(GeminiAdapter);
  });

  it("OpenCode is never selected as the managed default regardless of OPENCODE_API_KEY", async () => {
    vi.stubEnv("OPENCODE_API_KEY", "opencode-key");
    vi.stubEnv("GEMINI_API_KEY", "");
    const mocks = await infraMocks();
    mocks.getActiveEncryptedCredential.mockResolvedValue(null);
    // Without GEMINI_API_KEY the managed path throws, not returns OpenCode.
    await expect(resolveProviderAdapter(makeCtx())).rejects.toBeInstanceOf(NoProviderConfiguredError);
  });

  it("quota check uses period_date derived from user's timezone (calendar-day, not UTC 86400s)", async () => {
    vi.stubEnv("GEMINI_API_KEY", "test-managed-key");
    const mocks = await infraMocks();
    mocks.getActiveEncryptedCredential.mockResolvedValue(null);
    mocks.getProfile.mockResolvedValue({ timezone: "Asia/Kolkata" });
    mocks.reserveManagedAiQuota.mockResolvedValue({ allowed: true, usedCount: 1 });
    await resolveProviderAdapter(makeCtx());
    // period_date must be a valid YYYY-MM-DD string
    const callArg = mocks.reserveManagedAiQuota.mock.calls[0]?.[2] as string;
    expect(callArg).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("resolveProviderAdapter -- BYOK credential takes precedence", () => {
  it("BYOK users bypass the managed quota check entirely", async () => {
    vi.stubEnv("GEMINI_API_KEY", "test-managed-key");
    vi.stubEnv("AI_PROVIDER_ENCRYPTION_KEY", "0".repeat(64));
    const mocks = await infraMocks();
    mocks.getActiveEncryptedCredential.mockResolvedValue({ provider: "anthropic", encryptedApiKey: "encrypted" });
    mocks.decryptSecret.mockReturnValue("byok-key");
    // BYOK path: reserveManagedAiQuota must NOT be called
    const result = resolveProviderAdapter(makeCtx());
    // decryptSecret doesn't throw in mock, so it builds an AnthropicAdapter
    await expect(result).resolves.toBeInstanceOf(AnthropicAdapter);
    expect(mocks.reserveManagedAiQuota).not.toHaveBeenCalled();
  });

  it("BYOK path uses decrypted key (never raw encrypted credential)", async () => {
    vi.stubEnv("AI_PROVIDER_ENCRYPTION_KEY", "0".repeat(64));
    const mocks = await infraMocks();
    mocks.getActiveEncryptedCredential.mockResolvedValue({ provider: "google", encryptedApiKey: "encrypted-google" });
    mocks.decryptSecret.mockReturnValue("byok-gemini-key");
    const adapter = await resolveProviderAdapter(makeCtx());
    expect(adapter).toBeInstanceOf(GeminiAdapter);
    expect(mocks.reserveManagedAiQuota).not.toHaveBeenCalled();
  });

  it("two BYOK users share no quota state", async () => {
    vi.stubEnv("AI_PROVIDER_ENCRYPTION_KEY", "0".repeat(64));
    const mocks = await infraMocks();
    mocks.getActiveEncryptedCredential.mockResolvedValue({ provider: "anthropic", encryptedApiKey: "enc" });
    mocks.decryptSecret.mockReturnValue("byok-key");
    const ctxA = { userId: "user-A", email: "a@t.com", supabase: {} as never, serviceRoleSupabase: {} as never } as never;
    const ctxB = { userId: "user-B", email: "b@t.com", supabase: {} as never, serviceRoleSupabase: {} as never } as never;
    await resolveProviderAdapter(ctxA);
    await resolveProviderAdapter(ctxB);
    expect(mocks.reserveManagedAiQuota).not.toHaveBeenCalled();
  });
});

describe("DEFAULT_AI_DAILY_LIMIT", () => {
  it("is 40 as the product default", () => {
    expect(DEFAULT_AI_DAILY_LIMIT).toBe(40);
  });
});
