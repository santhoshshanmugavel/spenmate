import { reserveManagedAiQuota, releaseManagedAiQuota, decryptSecret, getActiveEncryptedCredential, getProfile, type AiProvider } from "@spencare/domain-infra";
import type { AuthContext } from "@spencare/domain-application";
import { AnthropicAdapter } from "./adapters/anthropicAdapter.js";
import { OpenAiAdapter } from "./adapters/openaiAdapter.js";
import { GeminiAdapter } from "./adapters/geminiAdapter.js";
import { NoProviderConfiguredError, ProviderNotImplementedError, DailyQuotaExhaustedError } from "./provider.js";
import type { AiProviderAdapter } from "./provider.js";
import { computeQuotaPeriod } from "./quotaPeriod.js";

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
 */
export const IMPLEMENTED_PROVIDERS: readonly AiProvider[] = ["anthropic", "openai", "google"];

export function isProviderImplemented(provider: AiProvider): boolean {
  return IMPLEMENTED_PROVIDERS.includes(provider);
}

/**
 * Result of resolving a provider. BYOK paths carry no release callback and
 * isManaged=false. The managed OpenCode Console path carries a releaseQuota
 * callback (async, non-fatal) and isManaged=true so the orchestrator can:
 *   a) release the reservation if the provider call fails, and
 *   b) show a managed-specific error message instead of BYOK error copy.
 */
export interface ProviderResolution {
  adapter: AiProviderAdapter;
  /**
   * Releases the quota reservation atomically incremented before this call.
   * Must be called (and awaited, errors caught) on any error path that returns
   * before a successful customer-visible response is delivered.
   * Undefined for BYOK paths — those never enter the managed quota lifecycle.
   */
  releaseQuota?: () => Promise<void>;
  /** True when this resolution used the platform-managed OpenCode Console key. */
  isManaged: boolean;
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
export function buildAdapterForProvider(provider: AiProvider, apiKey: string): AiProviderAdapter {
  switch (provider) {
    case "anthropic":
      return new AnthropicAdapter(apiKey);
    case "openai":
      return new OpenAiAdapter(apiKey);
    case "google":
      return new GeminiAdapter(apiKey);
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
 * Model Resolver (ai-architecture.md §1): reads the user's stored,
 * encrypted credential, decrypts it server-side ONLY (never returned,
 * never logged), and picks the matching adapter.
 */
export async function resolveProviderAdapter(ctx: AuthContext): Promise<ProviderResolution> {
  const credential = await getActiveEncryptedCredential(ctx.serviceRoleSupabase, ctx.userId);
  if (!credential) {
    return resolveDefaultAdapter(ctx);
  }

  // Named per-secret-type env var, matching the established
  // TOTP_ENCRYPTION_KEY convention (Phase 5) rather than sharing a key
  // across unrelated secret types.
  const apiKey = decryptSecret(credential.encryptedApiKey, process.env.AI_PROVIDER_ENCRYPTION_KEY);

  try {
    return { adapter: buildAdapterForProvider(credential.provider, apiKey), isManaged: false };
  } catch (err) {
    if (err instanceof ProviderNotImplementedError) {
      // A stored credential for a not-yet-implemented provider should be
      // structurally unreachable now (Phase 17's connect/switch flow
      // rejects unimplemented providers before ever writing one) -- this
      // branch exists only as a safe fallback, surfaced as the same
      // "provider unavailable" product state a genuine outage would show,
      // never a fabricated reply (ai-architecture.md §6).
      throw new NoProviderConfiguredError(err.message);
    }
    throw err;
  }
}

/** Default AI messages per user per calendar day; override with DEFAULT_AI_DAILY_LIMIT env var. */
export const DEFAULT_AI_DAILY_LIMIT = 40;

/** OpenCode Console Anthropic-compatible endpoint. */
const OPENCODE_CONSOLE_BASE_URL = "https://opencode.ai/inference/anthropic";

/**
 * Managed-default model via OpenCode Console; override with OPENCODE_MANAGED_MODEL.
 * Independent of any BYOK model selection.
 */
const DEFAULT_MANAGED_OPENCODE_MODEL = "claude-haiku-5-5";

/**
 * No BYOK key: fall back to the platform-managed OpenCode Console provider when
 * `OPENCODE_API_KEY` is set, capped per user per calendar day in their saved
 * account timezone (UTC fallback when no valid timezone is saved).
 *
 * Throws `DailyQuotaExhaustedError` (not `ProviderRateLimitError`) so the
 * orchestrator and route can surface the structured quota payload (exact
 * reset time + timezone) rather than a generic rate-limit message.
 *
 * BYOK users never reach this path and are never subject to this cap.
 */
async function resolveDefaultAdapter(ctx: AuthContext): Promise<ProviderResolution> {
  const key = process.env.OPENCODE_API_KEY?.trim();
  if (!key) throw new NoProviderConfiguredError();

  // Read the user's saved timezone for calendar-day period calculation.
  // The profile read uses the authenticated session client (RLS: own row only).
  // Falls back to UTC silently if the profile read fails or timezone is missing/invalid.
  let timezone: string | null = null;
  try {
    const profile = await getProfile(ctx.supabase, ctx.userId);
    timezone = profile?.timezone ?? null;
  } catch {
    // Non-fatal: falls back to UTC (communicated to user via isUtcFallback flag in exhausted state)
    timezone = null;
  }

  const period = computeQuotaPeriod(timezone);
  const limit = Number(process.env.DEFAULT_AI_DAILY_LIMIT) || DEFAULT_AI_DAILY_LIMIT;

  const quota = await reserveManagedAiQuota(
    ctx.serviceRoleSupabase,
    ctx.userId,
    period.periodDate,
    limit,
  );

  if (!quota.allowed) {
    throw new DailyQuotaExhaustedError({
      limit,
      usedCount: quota.usedCount,
      resetAt: period.resetAt.toISOString(),
      timezone: period.timezone,
      timezoneAbbr: period.timezoneAbbr,
      isUtcFallback: period.isUtcFallback,
    });
  }

  // Release callback: called by the orchestrator if the provider call fails
  // before delivering a successful customer-visible response. Non-fatal.
  const releaseQuota = async (): Promise<void> => {
    try {
      await releaseManagedAiQuota(ctx.serviceRoleSupabase, ctx.userId, period.periodDate);
    } catch {
      // Non-fatal: a failed release is logged server-side but must never
      // propagate as a new error to the customer.
    }
  };

  const managedModel = process.env.OPENCODE_MANAGED_MODEL?.trim() || DEFAULT_MANAGED_OPENCODE_MODEL;
  return { adapter: new AnthropicAdapter(key, managedModel, OPENCODE_CONSOLE_BASE_URL), releaseQuota, isManaged: true };
}
