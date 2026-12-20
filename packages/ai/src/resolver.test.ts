import { beforeEach, describe, expect, it, vi } from "vitest";
import { decryptSecret, getActiveEncryptedCredential } from "@spencare/domain-infra";
import {
  buildAdapterForProvider,
  IMPLEMENTED_PROVIDERS,
  isProviderImplemented,
  resolveProviderAdapter,
  resolveProviderSource,
  type ProviderSourceEnv,
} from "./resolver.js";
import { ManagedAiConfigurationError, NoProviderConfiguredError, ProviderNotImplementedError } from "./provider.js";
import { AnthropicAdapter } from "./adapters/anthropicAdapter.js";
import { OpenAiAdapter } from "./adapters/openaiAdapter.js";
import { GeminiAdapter } from "./adapters/geminiAdapter.js";
import { SubqAdapter } from "./adapters/subqAdapter.js";

// Only the two credential functions the resolver reads are replaced; the
// real adapters stay real, so a resolution test proves the actual adapter
// class it builds (never a stand-in).
vi.mock("@spencare/domain-infra", () => ({
  getActiveEncryptedCredential: vi.fn(),
  decryptSecret: vi.fn(),
}));

// Subclass wrappers so a test can synthesize a constructor failure while
// every other test still gets the real adapter (and `instanceof` keeps
// working: a subclass instance is an instance of the subclass).
const subqConstruction = vi.hoisted(() => ({ fail: false }));

vi.mock("./adapters/subqAdapter.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./adapters/subqAdapter.js")>();
  class SubqAdapter extends actual.SubqAdapter {
    constructor(apiKey: string) {
      if (subqConstruction.fail) throw new Error("synthetic SDK constructor failure");
      super(apiKey);
    }
  }
  return { ...actual, SubqAdapter };
});

const ctx = { userId: "u1", email: "a@b.com", supabase: {} as never, serviceRoleSupabase: {} as never };

function storedCredential(provider: string) {
  return { provider, encryptedApiKey: "encrypted-value" } as never;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getActiveEncryptedCredential).mockResolvedValue(null);
  vi.mocked(decryptSecret).mockReturnValue("byok-test-key");
});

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

  it("builds a real SubqAdapter for 'subq' (managed provider)", () => {
    expect(buildAdapterForProvider("subq", "test-key")).toBeInstanceOf(SubqAdapter);
  });

  it("still throws ProviderNotImplementedError for openrouter/other -- never silently returns something", () => {
    expect(() => buildAdapterForProvider("openrouter", "key")).toThrow(ProviderNotImplementedError);
    expect(() => buildAdapterForProvider("other", "key")).toThrow(ProviderNotImplementedError);
  });

  it("every implemented provider reports its own correct `.provider` name on the built adapter", () => {
    expect(buildAdapterForProvider("anthropic", "k").provider).toBe("anthropic");
    expect(buildAdapterForProvider("openai", "k").provider).toBe("openai");
    expect(buildAdapterForProvider("google", "k").provider).toBe("google");
    expect(buildAdapterForProvider("subq", "k").provider).toBe("subq");
  });
});

// ---------------------------------------------------------------------------
// Provider-source resolution contract
// ---------------------------------------------------------------------------

/** Sentinel standing in for a real platform key: it must never leak. */
const MANAGED_SECRET = "managed-key-sentinel-never-log";

const managedEnv: ProviderSourceEnv = {
  MANAGED_AI_ENABLED: "true",
  SUBQ_API_KEY: MANAGED_SECRET,
};

// buildAdapterForProvider also supports "subq" (managed provider)
// IMPLEMENTED_PROVIDERS intentionally excludes "subq" (not a BYOK option)

/**
 * Every shape a caller might hand to a serializer. `direct` uses the
 * resolution's own (non-enumerable) `toJSON`; the others are the copy shapes
 * that drop `toJSON` and would expose any enumerable own property left on it.
 */
function serializedForms(value: unknown): Record<string, string> {
  return {
    direct: JSON.stringify(value),
    spread: JSON.stringify({ ...(value as object) }),
    assign: JSON.stringify(Object.assign({}, value)),
    nested: JSON.stringify({ nested: value }),
    array: JSON.stringify([value]),
  };
}

/** The safe attribution payload each copy shape is expected to yield. */
function expectedAttribution(shape: string, payload: object): unknown {
  if (shape === "nested") return { nested: payload };
  if (shape === "array") return [payload];
  return payload;
}

describe("resolveProviderSource", () => {
  it("with a byok preference, BYOK is used whenever a usable user credential exists, even with managed fully configured", async () => {
    vi.mocked(getActiveEncryptedCredential).mockResolvedValue(storedCredential("anthropic"));

    const result = await resolveProviderSource(ctx, managedEnv, "byok");

    expect(result.source).toBe("byok");
    if (result.source !== "byok") throw new Error("expected byok");
    expect(result.adapter).toBeInstanceOf(AnthropicAdapter);
    expect(result.adapter.provider).toBe("anthropic");
  });

  it("chooses managed only when the flag is exactly \"true\" AND the platform key is set", async () => {
    const result = await resolveProviderSource(ctx, managedEnv, "managed");

    expect(result.source).toBe("managed");
    if (result.source !== "managed") throw new Error("expected managed");
    expect(result.adapter).toBeInstanceOf(SubqAdapter);
    expect(result.adapter.provider).toBe("subq");
    // Under a managed preference BYOK is never consulted -- not even to check
    // whether a user credential exists -- and the platform key never passes
    // through the user-credential decrypt path.
    expect(getActiveEncryptedCredential).not.toHaveBeenCalled();
    expect(decryptSecret).not.toHaveBeenCalled();
  });

  it("honors an explicit supported managed provider instead of the SubQ default", async () => {
    const result = await resolveProviderSource(ctx, { ...managedEnv, SPENCARE_MANAGED_AI_PROVIDER: "openai" }, "managed");

    expect(result.source).toBe("managed");
    if (result.source !== "managed") throw new Error("expected managed");
    expect(result.adapter).toBeInstanceOf(OpenAiAdapter);
    expect(result.adapter.provider).toBe("openai");
  });

  it("never chooses managed when the flag is off, even with a platform key present", async () => {
    const result = await resolveProviderSource(ctx, { SUBQ_API_KEY: MANAGED_SECRET }, "managed");

    expect(result.source).toBe("none");
    if (result.source !== "none") throw new Error("expected none");
    expect(result.reason).toBe("managed_ai_disabled");
    expect("adapter" in result).toBe(false);
  });

  it("treats only the exact string \"true\" as enabling managed AI", async () => {
    for (const flag of ["1", "TRUE", "True", "yes", "false", ""]) {
      const result = await resolveProviderSource(ctx, { MANAGED_AI_ENABLED: flag, SUBQ_API_KEY: MANAGED_SECRET }, "managed");
      expect(result.source, `flag ${JSON.stringify(flag)}`).toBe("none");
    }
  });

  it("returns a typed configuration error (no adapter) when the flag is on but the key is missing", async () => {
    const result = await resolveProviderSource(ctx, { MANAGED_AI_ENABLED: "true" }, "managed");

    expect(result.source).toBe("none");
    if (result.source !== "none") throw new Error("expected none");
    expect(result.reason).toBe("managed_ai_misconfigured");
    expect(result.error).toBeInstanceOf(ManagedAiConfigurationError);
    expect((result.error as ManagedAiConfigurationError).code).toBe("missing_api_key");
    expect("adapter" in result).toBe(false);
  });

  it("treats a whitespace-only platform key as missing", async () => {
    const result = await resolveProviderSource(ctx, { MANAGED_AI_ENABLED: "true", SUBQ_API_KEY: "   " }, "managed");

    expect(result.source).toBe("none");
    if (result.source !== "none") throw new Error("expected none");
    expect((result.error as ManagedAiConfigurationError).code).toBe("missing_api_key");
  });

  it("returns a typed configuration error for an unsupported managed provider", async () => {
    const result = await resolveProviderSource(ctx, { ...managedEnv, SPENCARE_MANAGED_AI_PROVIDER: "openrouter" }, "managed");

    expect(result.source).toBe("none");
    if (result.source !== "none") throw new Error("expected none");
    expect(result.reason).toBe("managed_ai_misconfigured");
    expect((result.error as ManagedAiConfigurationError).code).toBe("unsupported_provider");
    expect("adapter" in result).toBe(false);
  });

  it("surfaces a BYOK failure instead of falling back to a fully configured managed source", async () => {
    vi.mocked(getActiveEncryptedCredential).mockResolvedValue(storedCredential("openrouter"));

    const result = await resolveProviderSource(ctx, managedEnv, "byok");

    expect(result.source).toBe("none");
    if (result.source !== "none") throw new Error("expected none");
    expect(result.reason).toBe("byok_failed");
    expect(result.error).toBeInstanceOf(NoProviderConfiguredError);
    expect("adapter" in result).toBe(false);
  });

  it("surfaces a decrypt failure instead of falling back to managed", async () => {
    vi.mocked(getActiveEncryptedCredential).mockResolvedValue(storedCredential("anthropic"));
    vi.mocked(decryptSecret).mockImplementation(() => {
      throw new Error("decrypt failed");
    });

    const result = await resolveProviderSource(ctx, managedEnv, "byok");

    expect(result.source).toBe("none");
    if (result.source !== "none") throw new Error("expected none");
    expect(result.reason).toBe("byok_failed");
    expect(result.error?.message).toBe("decrypt failed");
  });

  it("never uses BYOK as a fallback when managed configuration itself is invalid", async () => {
    const result = await resolveProviderSource(ctx, { ...managedEnv, SPENCARE_MANAGED_AI_PROVIDER: "openrouter" }, "managed");

    expect(result.source).toBe("none");
    if (result.source !== "none") throw new Error("expected none");
    expect(result.reason).toBe("managed_ai_misconfigured");
    // Under a managed preference BYOK is never read at all -- a managed
    // failure can never trigger a fallback resolution.
    expect(getActiveEncryptedCredential).not.toHaveBeenCalled();
  });

  it("attributes the source explicitly, independent of the adapter's provider name", async () => {
    // A managed-funded OpenAI adapter: source is "managed", provider is
    // "openai" -- the two fields are never derived from each other.
    const result = await resolveProviderSource(ctx, { ...managedEnv, SPENCARE_MANAGED_AI_PROVIDER: "openai" }, "managed");

    expect(result.source).toBe("managed");
    if (result.source !== "managed") throw new Error("expected managed");
    expect(result.adapter.provider).toBe("openai");
  });

  it("never embeds the platform key in configuration errors", async () => {
    const result = await resolveProviderSource(ctx, { ...managedEnv, SPENCARE_MANAGED_AI_PROVIDER: "openrouter" }, "managed");

    if (result.source !== "none") throw new Error("expected none");
    expect(String(result.error)).not.toContain(MANAGED_SECRET);
    expect(result.error?.message).not.toContain(MANAGED_SECRET);
    expect(result.error?.stack ?? "").not.toContain(MANAGED_SECRET);
    expect(JSON.stringify({ reason: result.reason, name: result.error?.name, message: result.error?.message })).not.toContain(MANAGED_SECRET);
  });

  it("serializes a managed resolution to attribution metadata only -- the SDK client (and its key) never appears", async () => {
    const result = await resolveProviderSource(ctx, managedEnv, "managed");

    expect(result.source).toBe("managed");
    const direct = JSON.stringify(result);
    const nested = JSON.stringify({ nested: result });
    for (const serialized of [direct, nested]) {
      expect(serialized).not.toContain(MANAGED_SECRET);
      expect(serialized).toContain("managed");
    }
    expect(JSON.parse(direct)).toEqual({ source: "managed" });
    expect(JSON.parse(nested)).toEqual({ nested: { source: "managed" } });
  });

  it("serializes a BYOK resolution to attribution metadata only -- the adapter's key never appears", async () => {
    vi.mocked(getActiveEncryptedCredential).mockResolvedValue(storedCredential("anthropic"));

    const result = await resolveProviderSource(ctx, {}, "byok");
    expect(result.source).toBe("byok");
    const serialized = JSON.stringify({ nested: result });
    expect(serialized).not.toContain("byok-test-key");
    expect(JSON.parse(serialized)).toEqual({ nested: { source: "byok" } });
  });

  it("never re-serializes a managed resolution's adapter (or its key) through any copy shape", async () => {
    const result = await resolveProviderSource(ctx, managedEnv, "managed");
    expect(result.source).toBe("managed");

    for (const [shape, serialized] of Object.entries(serializedForms(result))) {
      expect(serialized, shape).not.toContain(MANAGED_SECRET);
      expect(JSON.parse(serialized), shape).toEqual(expectedAttribution(shape, { source: "managed" }));
    }
    // The adapter is non-enumerable, so a spread copy carries attribution only.
    expect(Object.keys({ ...result })).toEqual(["source"]);
  });

  it("never re-serializes a BYOK resolution's adapter (or its key) through any copy shape", async () => {
    vi.mocked(getActiveEncryptedCredential).mockResolvedValue(storedCredential("anthropic"));

    const result = await resolveProviderSource(ctx, {}, "byok");
    expect(result.source).toBe("byok");

    for (const [shape, serialized] of Object.entries(serializedForms(result))) {
      expect(serialized, shape).not.toContain("byok-test-key");
      expect(JSON.parse(serialized), shape).toEqual(expectedAttribution(shape, { source: "byok" }));
    }
  });

  it("never re-serializes a none resolution's typed error through any copy shape", async () => {
    const sentinel = "error-sentinel-never-serialize";
    const result = await resolveProviderSource(ctx, { MANAGED_AI_ENABLED: "true" }, "managed");
    expect(result.source).toBe("none");
    if (result.source !== "none") throw new Error("expected none");
    expect(result.error).toBeInstanceOf(ManagedAiConfigurationError);

    // Adversarial: make the wrapped error as leaky as a real one could be -- a
    // sentinel in its message plus an own enumerable property. If `error` were
    // enumerable on the resolution, a spread copy would serialize all of this.
    const error = result.error as ManagedAiConfigurationError;
    error.message = `${sentinel} ${error.message}`;
    Object.assign(error, { leaked: sentinel });

    for (const [shape, serialized] of Object.entries(serializedForms(result))) {
      expect(serialized, shape).not.toContain(sentinel);
    }
    // Still reachable for callers/tests, with its typed code intact.
    expect(result.error).toBe(error);
    expect(error.code).toBe("missing_api_key");
  });

  it("keeps `adapter` executable but non-enumerable, and excludes the typed error from a none resolution's JSON", async () => {
    const resolved = await resolveProviderSource(ctx, managedEnv, "managed");
    if (resolved.source === "none") throw new Error("expected managed");
    expect("adapter" in resolved).toBe(true);
    expect(Object.keys(resolved)).not.toContain("adapter");
    expect(resolved.adapter.provider).toBe("subq");
    expect(typeof resolved.adapter.chat).toBe("function");

    const failed = await resolveProviderSource(ctx, { MANAGED_AI_ENABLED: "true" }, "managed");
    if (failed.source !== "none") throw new Error("expected none");
    const serialized = JSON.stringify(failed);
    expect(JSON.parse(serialized)).toEqual({ source: "none", reason: "managed_ai_misconfigured" });
    expect(serialized).not.toContain("Managed AI");
  });

  it("returns a typed adapter_construction_failed error when the managed adapter constructor throws -- no raw SDK message, no BYOK fallback", async () => {
    subqConstruction.fail = true;
    try {
      const result = await resolveProviderSource(ctx, managedEnv, "managed");

      expect(result.source).toBe("none");
      if (result.source !== "none") throw new Error("expected none");
      expect(result.reason).toBe("managed_ai_misconfigured");
      expect(result.error).toBeInstanceOf(ManagedAiConfigurationError);
      expect((result.error as ManagedAiConfigurationError).code).toBe("adapter_construction_failed");
      expect(result.error?.message).not.toContain("synthetic");
      expect(JSON.stringify(result)).not.toContain("synthetic");
      // A managed failure never triggers a fallback resolution.
      expect(getActiveEncryptedCredential).not.toHaveBeenCalled();
    } finally {
      subqConstruction.fail = false;
    }
  });
});

describe("resolveProviderAdapter (BYOK-only behavior unchanged)", () => {
  it("throws NoProviderConfiguredError when no credential is stored", async () => {
    await expect(resolveProviderAdapter(ctx)).rejects.toBeInstanceOf(NoProviderConfiguredError);
  });

  it("returns the stored BYOK adapter when a credential resolves", async () => {
    vi.mocked(getActiveEncryptedCredential).mockResolvedValue(storedCredential("google"));

    const adapter = await resolveProviderAdapter(ctx);

    expect(adapter).toBeInstanceOf(GeminiAdapter);
    expect(adapter.provider).toBe("google");
    expect(decryptSecret).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Provider preference (profiles.ai_provider_preference)
// ---------------------------------------------------------------------------

/**
 * The persisted preference changes WHICH source is tried first, never the
 * fail-closed rules: an invalid BYOK credential never activates managed, and
 * managed is never reported active when disabled or misconfigured.
 */
describe("resolveProviderSource -- persisted provider preference", () => {
  it("an omitted preference uses the database default (managed), not a second code default", async () => {
    vi.mocked(getActiveEncryptedCredential).mockResolvedValue(storedCredential("anthropic"));

    const omitted = await resolveProviderSource(ctx, managedEnv);
    const explicitManaged = await resolveProviderSource(ctx, managedEnv, "managed");

    expect(omitted.source).toBe("managed");
    expect(explicitManaged.source).toBe("managed");
  });

  it("preference \"byok\" with a usable credential uses BYOK even when managed is configured", async () => {
    vi.mocked(getActiveEncryptedCredential).mockResolvedValue(storedCredential("anthropic"));

    const result = await resolveProviderSource(ctx, managedEnv, "byok");

    expect(result.source).toBe("byok");
    if (result.source !== "byok") throw new Error("expected byok");
    expect(result.adapter).toBeInstanceOf(AnthropicAdapter);
  });

  it("preference \"byok\" with no credential never spends the platform key", async () => {
    const result = await resolveProviderSource(ctx, managedEnv, "byok");

    expect(result.source).toBe("none");
    if (result.source !== "none") throw new Error("expected none");
    expect(result.reason).toBe("byok_preferred_no_credential");
  });

  it("preference \"byok\" with an invalid credential surfaces byok_failed -- no managed fallback", async () => {
    vi.mocked(getActiveEncryptedCredential).mockResolvedValue(storedCredential("anthropic"));
    vi.mocked(decryptSecret).mockImplementation(() => {
      throw new Error("decrypt failed");
    });

    const result = await resolveProviderSource(ctx, managedEnv, "byok");

    expect(result.source).toBe("none");
    if (result.source !== "none") throw new Error("expected none");
    expect(result.reason).toBe("byok_failed");
  });

  it("preference \"managed\" uses managed even when a usable BYOK credential exists (explicit choice)", async () => {
    vi.mocked(getActiveEncryptedCredential).mockResolvedValue(storedCredential("anthropic"));

    const result = await resolveProviderSource(ctx, managedEnv, "managed");

    expect(result.source).toBe("managed");
    if (result.source !== "managed") throw new Error("expected managed");
    expect(result.adapter).toBeInstanceOf(SubqAdapter);
  });

  it("preference \"managed\" with managed disabled never falls back to a usable BYOK key", async () => {
    vi.mocked(getActiveEncryptedCredential).mockResolvedValue(storedCredential("anthropic"));

    const result = await resolveProviderSource(ctx, {}, "managed");

    expect(result.source).toBe("none");
    if (result.source !== "none") throw new Error("expected none");
    expect(result.reason).toBe("managed_ai_disabled");
    // BYOK is never even read under a managed preference.
    expect(getActiveEncryptedCredential).not.toHaveBeenCalled();
  });

  it("preference \"managed\" with managed disabled and no credential reports managed_ai_disabled -- never managed active", async () => {
    const result = await resolveProviderSource(ctx, {}, "managed");

    expect(result.source).toBe("none");
    if (result.source !== "none") throw new Error("expected none");
    expect(result.reason).toBe("managed_ai_disabled");
  });

  it("preference \"managed\" with a misconfigured managed source and no credential reports managed_ai_misconfigured", async () => {
    const result = await resolveProviderSource(ctx, { MANAGED_AI_ENABLED: "true" }, "managed");

    expect(result.source).toBe("none");
    if (result.source !== "none") throw new Error("expected none");
    expect(result.reason).toBe("managed_ai_misconfigured");
    expect(result.error).toBeInstanceOf(ManagedAiConfigurationError);
  });

  it("preference \"managed\" ignores an invalid BYOK credential entirely (managed disabled wins)", async () => {
    vi.mocked(getActiveEncryptedCredential).mockResolvedValue(storedCredential("anthropic"));
    vi.mocked(decryptSecret).mockImplementation(() => {
      throw new Error("decrypt failed");
    });

    const result = await resolveProviderSource(ctx, {}, "managed");

    expect(result.source).toBe("none");
    if (result.source !== "none") throw new Error("expected none");
    expect(result.reason).toBe("managed_ai_disabled");
  });

  it("never reports managed active when it is unavailable, under any preference", async () => {
    vi.mocked(getActiveEncryptedCredential).mockResolvedValue(null);
    for (const preference of ["managed", "byok"] as const) {
      const result = await resolveProviderSource(ctx, {}, preference);
      expect(result.source).not.toBe("managed");
    }
  });

  it("an invalid stored credential never silently activates managed under a byok preference", async () => {
    vi.mocked(getActiveEncryptedCredential).mockResolvedValue(storedCredential("anthropic"));
    vi.mocked(decryptSecret).mockImplementation(() => {
      throw new Error("decrypt failed");
    });

    const result = await resolveProviderSource(ctx, managedEnv, "byok");

    expect(result.source).toBe("none");
    if (result.source !== "none") throw new Error("expected none");
    expect(result.reason).toBe("byok_failed");
  });
});
