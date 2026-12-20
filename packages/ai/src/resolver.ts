import { decryptSecret, getActiveEncryptedCredential, type AiProvider } from "@spencare/domain-infra";
import type { AuthContext } from "@spencare/domain-application";
import { AnthropicAdapter } from "./adapters/anthropicAdapter.js";
import { OpenAiAdapter } from "./adapters/openaiAdapter.js";
import { GeminiAdapter } from "./adapters/geminiAdapter.js";
import { SubqAdapter } from "./adapters/subqAdapter.js";
import { ManagedAiConfigurationError, NoProviderConfiguredError, ProviderNotImplementedError } from "./provider.js";
import type { AiProviderAdapter, AiProviderName } from "./provider.js";

/**
 * Providers with a real, working adapter today (Phase 17 locked decision
 * #1, extended Phase 29 Section 12-16: Spensa is now genuinely
 * provider-agnostic across Claude/OpenAI/Gemini, all built against the
 * SAME `AiProviderAdapter` interface -- no separate AI system per
 * provider). `openrouter`/`other` remain on the approved roster -- never
 * removed from the enum or the UI's provider list -- but are not
 * connectable yet. Adding one later is purely additive: a new adapter
 * file plus one entry here, no orchestration change (ADR-0008) -- exactly
 * how openai/google were just added, with zero changes to
 * orchestrator.ts, context.ts, or any tool.
 *
 * `subq` is the platform-managed provider (Managed AI). It is intentionally
 * NOT on the BYOK connectable list in the UI; it is wired only through
 * `resolveManagedProviderSource` using the server-side `SUBQ_API_KEY`.
 */
export const IMPLEMENTED_PROVIDERS: readonly AiProvider[] = ["anthropic", "openai", "google"];

export function isProviderImplemented(provider: AiProvider): boolean {
  return IMPLEMENTED_PROVIDERS.includes(provider);
}

/**
 * Builds an adapter for an explicit `(provider, apiKey)` pair -- used by
 * `validateProviderKey`/`connectProvider`/`switchProvider`/
 * `updateProviderKey` (`providerManagement.ts`) to validate a NOT-yet-
 * stored candidate key against the real provider, before anything is
 * written to the database. Distinct from `resolveProviderAdapter` below,
 * which reads the user's already-stored, already-validated credential --
 * this function never touches the database at all.
 */
export function buildAdapterForProvider(provider: AiProviderName, apiKey: string): AiProviderAdapter {
  switch (provider) {
    case "anthropic":
      return new AnthropicAdapter(apiKey);
    case "openai":
      return new OpenAiAdapter(apiKey);
    case "google":
      return new GeminiAdapter(apiKey);
    case "subq":
      return new SubqAdapter(apiKey);
    case "openrouter":
    case "other":
      throw new ProviderNotImplementedError(provider);
    default: {
      const exhaustive: never = provider;
      throw new ProviderNotImplementedError(String(exhaustive));
    }
  }
}

/**
 * The outcome of the BYOK half of resolution, kept discriminated so
 * `resolveProviderSource` can tell "the user has no credential at all"
 * (managed may apply) apart from "a credential exists but is unusable"
 * (must surface, never fall back).
 */
type ByokAttempt =
  | { readonly status: "resolved"; readonly adapter: AiProviderAdapter }
  | { readonly status: "no_credential" }
  | { readonly status: "failed"; readonly error: Error };

/** Never stringify an arbitrary thrown value: it could embed a secret. */
function asError(err: unknown): Error {
  return err instanceof Error ? err : new Error("Provider resolution failed.");
}

async function attemptByokResolution(ctx: AuthContext): Promise<ByokAttempt> {
  const credential = await getActiveEncryptedCredential(ctx.serviceRoleSupabase, ctx.userId);
  if (!credential) return { status: "no_credential" };

  // Named per-secret-type env var, matching the established
  // TOTP_ENCRYPTION_KEY convention (Phase 5) rather than sharing a key
  // across unrelated secret types.
  let apiKey: string;
  try {
    apiKey = decryptSecret(credential.encryptedApiKey, process.env.AI_PROVIDER_ENCRYPTION_KEY);
  } catch (err) {
    return { status: "failed", error: asError(err) };
  }

  try {
    return { status: "resolved", adapter: buildAdapterForProvider(credential.provider, apiKey) };
  } catch (err) {
    if (err instanceof ProviderNotImplementedError) {
      // A stored credential for a not-yet-implemented provider should be
      // structurally unreachable now (Phase 17's connect/switch flow
      // rejects unimplemented providers before ever writing one) -- this
      // branch exists only as a safe fallback, surfaced as the same
      // "provider unavailable" product state a genuine outage would show,
      // never a fabricated reply (ai-architecture.md §6).
      return { status: "failed", error: new NoProviderConfiguredError(err.message) };
    }
    return { status: "failed", error: asError(err) };
  }
}

/**
 * Model Resolver (ai-architecture.md §1): reads the user's stored,
 * encrypted credential, decrypts it server-side ONLY (never returned,
 * never logged), and picks the matching adapter.
 *
 * Behavior is unchanged by the provider-source contract below: it resolves
 * BYOK only and throws on every failure (no managed fallback lives here).
 *
 * @deprecated Use {@link resolveProviderSource} instead -- it is the
 * sanctioned provider-source contract that distinguishes BYOK from managed and
 * returns typed failures. This module-level export is retained only for
 * BYOK-only internal/test use; it is NOT part of the package public entry
 * point (index.ts does not re-export it), and it has no in-package production
 * caller.
 */
export async function resolveProviderAdapter(ctx: AuthContext): Promise<AiProviderAdapter> {
  const attempt = await attemptByokResolution(ctx);
  if (attempt.status === "resolved") return attempt.adapter;
  if (attempt.status === "failed") throw attempt.error;
  throw new NoProviderConfiguredError();
}

// ---------------------------------------------------------------------------
// Provider-source resolution contract
// ---------------------------------------------------------------------------

/**
 * The env surface this contract reads. Passed in explicitly (the
 * orchestrator passes `process.env`) so tests can prove each branch
 * without mutating the real environment.
 */
export interface ProviderSourceEnv {
  /** Feature flag: managed AI is enabled ONLY for the exact string "true". */
  readonly MANAGED_AI_ENABLED?: string;
  /**
   * Platform-funded SubQ API key (server-side only, never returned or logged).
   * This is the canonical managed AI credential: `SUBQ_API_KEY` already exists
   * in all Vercel environments (Production, Preview, Development). No duplicate
   * credential name is introduced; `SPENCARE_MANAGED_AI_API_KEY` is not read.
   */
  readonly SUBQ_API_KEY?: string;
  /**
   * Optional provider override for the platform key. Defaults to `"subq"`.
   * Currently only `"subq"` is valid for managed; setting anything else makes
   * managed unavailable (misconfigured) rather than silently falling back.
   */
  readonly SPENCARE_MANAGED_AI_PROVIDER?: string;
}

export type ProviderSourceKind = "byok" | "managed" | "none";

/** Attribution value for a source that actually produced an adapter. */
export type ActiveProviderSource = Exclude<ProviderSourceKind, "none">;

/**
 * The user's explicit, persisted preference (`profiles.ai_provider_preference`).
 * Same value set as {@link ProviderSourceKind} minus "none" so no translation
 * layer is needed. Defaults to "managed" -- the database default -- when no
 * preference is available; there is no second, conflicting default in code.
 */
export type ProviderPreference = ActiveProviderSource;

export type ProviderSourceNoneReason =
  /** A stored BYOK credential exists but is unusable -- surfaced, never replaced by managed. */
  | "byok_failed"
  /** No BYOK credential and the managed feature flag is off (the default). */
  | "managed_ai_disabled"
  /** Managed is flagged on but its configuration is invalid -- typed error attached. */
  | "managed_ai_misconfigured"
  /** The user prefers BYOK but has no stored credential -- managed is never used instead. */
  | "byok_preferred_no_credential";

/**
 * Explicit, discriminated provider-source result. `source` is the ONLY
 * attribution of which credential funded an adapter -- it is never inferred
 * from an adapter's provider/model name. `adapter` exists exactly when
 * `source` is "byok" or "managed"; a "none" result never carries one.
 */
export type ProviderSourceResolution =
  | { readonly source: "byok"; readonly adapter: AiProviderAdapter }
  | { readonly source: "managed"; readonly adapter: AiProviderAdapter }
  | { readonly source: "none"; readonly reason: ProviderSourceNoneReason; readonly error?: Error };

/**
 * Resolutions are handed to callers that may serialize them (logs, SSE
 * payloads, structured error reports). An adapter owns its provider client,
 * and some SDK clients keep the API key as an own enumerable property
 * (e.g. GoogleGenAI's `client.apiKey`), so a plain object literal leaks the
 * key through JSON.stringify. Every resolution is therefore built by these
 * factories, which guarantee:
 *
 *  - `adapter` is a NON-enumerable own property -- reachable as
 *    `resolution.adapter` for execution, invisible to serialization; and
 *  - `toJSON()` returns only safe attribution metadata (`source`, plus
 *    `reason` for "none") -- never the adapter, the typed error or a key.
 */
function adapterResolution(source: ActiveProviderSource, adapter: AiProviderAdapter): ProviderSourceResolution {
  const resolution =
    source === "byok" ? { source: "byok" as const, adapter } : { source: "managed" as const, adapter };
  Object.defineProperty(resolution, "adapter", { value: adapter, enumerable: false, writable: false, configurable: false });
  Object.defineProperty(resolution, "toJSON", { value: () => ({ source }), enumerable: false, writable: false, configurable: false });
  return resolution;
}

function noneResolution(reason: ProviderSourceNoneReason, error?: Error): ProviderSourceResolution {
  const resolution: { source: "none"; reason: ProviderSourceNoneReason; error?: Error } = { source: "none", reason };
  if (error !== undefined) {
    // Mirror `adapter`: reachable as `resolution.error` for callers and tests,
    // but NON-enumerable so a spread copy cannot re-serialize it. A spread
    // drops the non-enumerable `toJSON`, yet copies every enumerable own
    // property -- an enumerable error would then leak its message/stack (and
    // any payload it carries) through `{...resolution}`.
    Object.defineProperty(resolution, "error", {
      value: error,
      enumerable: false,
      writable: false,
      configurable: false,
    });
  }
  Object.defineProperty(resolution, "toJSON", {
    value: () => ({ source: "none", reason }),
    enumerable: false,
    writable: false,
    configurable: false,
  });
  return resolution;
}

type ManagedAttempt =
  | { readonly status: "resolved"; readonly adapter: AiProviderAdapter }
  | { readonly status: "disabled" }
  | { readonly status: "misconfigured"; readonly error: ManagedAiConfigurationError };

function resolveManagedProviderSource(env: ProviderSourceEnv): ManagedAttempt {
  // Strict equality, and off when unset: "1", "TRUE", "yes" are all off.
  if (env.MANAGED_AI_ENABLED !== "true") return { status: "disabled" };

  // SubQ is the platform-managed provider. `SUBQ_API_KEY` is the canonical
  // credential name already configured in all Vercel environments.
  // No duplicate env var is introduced; SPENCARE_MANAGED_AI_API_KEY is unused.
  const apiKey = env.SUBQ_API_KEY?.trim();
  if (!apiKey) {
    return { status: "misconfigured", error: new ManagedAiConfigurationError("missing_api_key") };
  }

  // Default to SubQ. An explicit SPENCARE_MANAGED_AI_PROVIDER override is
  // accepted only if buildAdapterForProvider can construct it; unknown values
  // are configuration failures, never silent fallbacks.
  const override = env.SPENCARE_MANAGED_AI_PROVIDER?.trim();
  const provider: AiProviderName = (override || "subq") as AiProviderName;

  try {
    return { status: "resolved", adapter: buildAdapterForProvider(provider, apiKey) };
  } catch (err) {
    if (err instanceof ProviderNotImplementedError) {
      return { status: "misconfigured", error: new ManagedAiConfigurationError("unsupported_provider") };
    }
    // A constructor failure (SDK init error, malformed key) is a managed
    // configuration failure: never leak the raw SDK message, never fall back
    // to BYOK, and never return a successful managed resolution.
    return { status: "misconfigured", error: new ManagedAiConfigurationError("adapter_construction_failed") };
  }
}

/**
 * Resolves which provider source funds this request:
 *
 * The persisted preference (`profiles.ai_provider_preference`) decides the
 * source. `undefined` means "no preference available" and uses this release's
 * BYOK default -- Managed AI is not offered, so no omitted or unknown value
 * can silently select it.
 *
 *  - "managed": only the managed source is attempted. When it is disabled or
 *    misconfigured the result is an explicit `none` with that reason -- BYOK
 *    is NEVER used as a fallback, even when a usable credential exists.
 *  - "byok": only the user's credential is attempted. A missing credential is
 *    `byok_preferred_no_credential`; an unusable one is `byok_failed` --
 *    managed is NEVER used as a fallback, in either direction.
 *
 * Managed counts as resolved only when `MANAGED_AI_ENABLED === "true"`, a
 * platform key is configured, and its adapter is constructible. That is a
 * configuration check, not proof of authentication or availability: provider
 * auth failures still surface later as typed provider errors.
 */
export async function resolveProviderSource(
  ctx: AuthContext,
  env: ProviderSourceEnv = process.env,
  preference: ProviderPreference = "byok",
): Promise<ProviderSourceResolution> {
  // An unexpected runtime value (the column is typed `string`) falls into the
  // BYOK default -- the only execution path offered in this release. Managed
  // resolution is reachable only by an explicit "managed" argument, which no
  // production caller passes.
  switch (preference) {
    case "managed": {
      const managed = resolveManagedProviderSource(env);
      if (managed.status === "resolved") return adapterResolution("managed", managed.adapter);
      if (managed.status === "misconfigured") return noneResolution("managed_ai_misconfigured", managed.error);
      return noneResolution("managed_ai_disabled");
    }
    case "byok":
    default: {
      const byok = await attemptByokResolution(ctx);
      if (byok.status === "resolved") return adapterResolution("byok", byok.adapter);
      if (byok.status === "failed") return noneResolution("byok_failed", byok.error);
      return noneResolution("byok_preferred_no_credential");
    }
  }
}
