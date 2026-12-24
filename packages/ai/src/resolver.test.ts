import { afterEach, describe, expect, it, vi } from "vitest";
import { buildAdapterForProvider, IMPLEMENTED_PROVIDERS, isProviderImplemented, resolveProviderAdapter } from "./resolver.js";
import { NoProviderConfiguredError, ProviderNotImplementedError, ProviderRateLimitError } from "./provider.js";
import { OpenCodeAdapter } from "./adapters/opencodeAdapter.js";
import { AnthropicAdapter } from "./adapters/anthropicAdapter.js";
import { OpenAiAdapter } from "./adapters/openaiAdapter.js";
import { GeminiAdapter } from "./adapters/geminiAdapter.js";
import { encryptSecret } from "@spencare/domain-infra";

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

describe("resolveProviderAdapter -- platform default fallback", () => {
  // No stored BYOK credential; the rate-limit RPC answer is injectable.
  const ctxWith = (rpcAllows: boolean) => {
    const rpc = vi.fn(async () => ({ data: rpcAllows, error: null }));
    const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: null, error: null }) };
    const ctx = { userId: "u1", serviceRoleSupabase: { from: () => query, rpc } } as never;
    return { ctx, rpc };
  };

  afterEach(() => vi.unstubAllEnvs());

  it("uses the OpenCode default when the user has no key and the platform key is set", async () => {
    vi.stubEnv("OPENCODE_API_KEY", "test-platform-key");
    const { ctx, rpc } = ctxWith(true);
    expect(await resolveProviderAdapter(ctx, "conv-1")).toBeInstanceOf(OpenCodeAdapter);
    expect(rpc).toHaveBeenCalledWith("check_and_increment_rate_limit", expect.objectContaining({ p_bucket_key: "default_ai:u1", p_window_seconds: 86400 }));
  });

  it("throws NoProviderConfiguredError when there is no BYOK key and no platform key", async () => {
    vi.stubEnv("OPENCODE_API_KEY", "");
    await expect(resolveProviderAdapter(ctxWith(true).ctx, "conv-1")).rejects.toBeInstanceOf(NoProviderConfiguredError);
  });

  it("throws a rate-limit error pointing at BYOK once the daily cap is used", async () => {
    vi.stubEnv("OPENCODE_API_KEY", "test-platform-key");
    await expect(resolveProviderAdapter(ctxWith(false).ctx, "conv-1")).rejects.toThrow(ProviderRateLimitError);
  });
});

describe("resolveProviderAdapter -- BYOK priority and no silent fallback to the platform key", () => {
  const KEY = "ab".repeat(32);
  const ctxWithRow = (row: { provider: string; encrypted_api_key: string } | null, error: Error | null = null) => {
    const rpc = vi.fn(async () => ({ data: true, error: null }));
    const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: row, error }) };
    return { ctx: { userId: "u1", serviceRoleSupabase: { from: () => query, rpc } } as never, rpc };
  };
  const stored = (provider: string, key: string, encKey = KEY) => ({ provider, encrypted_api_key: `\\x${encryptSecret(key, encKey).toString("hex")}` });

  afterEach(() => vi.unstubAllEnvs());

  it.each([["anthropic", AnthropicAdapter], ["openai", OpenAiAdapter], ["google", GeminiAdapter]] as const)("a stored %s key wins over the platform default and is never quota-checked", async (provider, Cls) => {
    vi.stubEnv("OPENCODE_API_KEY", "test-platform-key");
    vi.stubEnv("AI_PROVIDER_ENCRYPTION_KEY", KEY);
    const { ctx, rpc } = ctxWithRow(stored(provider, "user-key"));
    expect(await resolveProviderAdapter(ctx, "conv-1")).toBeInstanceOf(Cls);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("an undecryptable stored key fails instead of falling back to the platform key, and consumes no platform quota", async () => {
    vi.stubEnv("OPENCODE_API_KEY", "test-platform-key");
    vi.stubEnv("AI_PROVIDER_ENCRYPTION_KEY", KEY);
    const { ctx, rpc } = ctxWithRow(stored("openai", "user-key", "cd".repeat(32)));
    await expect(resolveProviderAdapter(ctx, "conv-1")).rejects.toThrow();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("a failure reading the stored credential fails instead of falling back to the platform key", async () => {
    vi.stubEnv("OPENCODE_API_KEY", "test-platform-key");
    const { ctx, rpc } = ctxWithRow(null, new Error("db down"));
    await expect(resolveProviderAdapter(ctx, "conv-1")).rejects.toThrow("db down");
    expect(rpc).not.toHaveBeenCalled();
  });
});
