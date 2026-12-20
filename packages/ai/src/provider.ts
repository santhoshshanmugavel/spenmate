/**
 * Provider abstraction (ai-architecture.md §1). Orchestration code is
 * written entirely against this interface -- it never imports a provider
 * SDK directly (dependency-cruiser enforces this, see .dependency-
 * cruiser.cjs). Only files under `adapters/` may import a provider SDK.
 */

export type AiProviderName = "anthropic" | "openai" | "google" | "openrouter" | "subq" | "other";

export interface ToolDefinition {
  name: string;
  description: string;
  /** JSON-schema-shaped input description handed to the provider -- generated from the tool's Zod schema, never hand-duplicated. */
  inputSchema: Record<string, unknown>;
}

export interface ChatMessage {
  role: "user" | "assistant" | "tool";
  /** Plain text for user/assistant turns; a tool-result payload for role "tool". */
  content: string;
  /** Present only on a "tool" role message -- which tool call this result answers. */
  toolCallId?: string;
  /** Present only on a "tool" role message -- the name of the tool that was called. Required by Gemini's functionResponse.name. */
  toolName?: string;
}

export type AiEvent =
  | { type: "text_delta"; text: string }
  | { type: "tool_call"; id: string; name: string; arguments: Record<string, unknown> }
  | { type: "message_stop" }
  | { type: "error"; message: string };

export interface AiProviderAdapter {
  provider: AiProviderName;
  /**
   * `system` is a plain, provider-agnostic instruction string (Spensa
   * Spec v1.0 Correction Pass, Conflict-2: `systemPrompt.ts`'s
   * `SPENSA_SYSTEM_PROMPT`, defined once at the orchestration layer).
   * Each adapter maps it into whatever its own SDK expects -- Anthropic's
   * top-level `system` field, or a future OpenAI/Gemini/OpenRouter
   * adapter's own equivalent -- so the prompt content itself is never
   * duplicated per provider.
   */
  chat(messages: ChatMessage[], tools: ToolDefinition[], system?: string): AsyncIterable<AiEvent>;
  validateKey(key: string): Promise<{ valid: boolean; error?: string }>;
}

/**
 * SEC-14 Pass 3: raw provider SDK error text can echo request content --
 * prompts, model ids, and sometimes credentials, PII or amounts. Typed
 * provider errors therefore carry a stable class/code plus, at most, a
 * numeric HTTP status as a safe diagnostic; the raw SDK message is never
 * propagated into an error (or into anything a caller can display).
 */
export function safeProviderDiagnostic(err: unknown): string | undefined {
  if (err === null || typeof err !== "object") return undefined;
  const status = (err as { status?: unknown }).status ?? (err as { statusCode?: unknown }).statusCode;
  return typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599
    ? `HTTP ${status}`
    : undefined;
}

function withProviderDiagnostic(message: string, diagnostic?: string): string {
  return diagnostic === undefined ? message : `${message} (${diagnostic})`;
}

export class ProviderOutageError extends Error {
  constructor(diagnostic?: string) {
    super(withProviderDiagnostic("Spensa is unavailable right now.", diagnostic));
    this.name = "ProviderOutageError";
  }
}

export class ProviderRateLimitError extends Error {
  constructor(diagnostic?: string) {
    super(withProviderDiagnostic("Spensa is receiving a lot of requests right now. Please wait a moment and try again.", diagnostic));
    this.name = "ProviderRateLimitError";
  }
}

export class MalformedProviderResponseError extends Error {
  constructor(diagnostic?: string) {
    super(withProviderDiagnostic("Spensa received an unexpected response and could not continue.", diagnostic));
    this.name = "MalformedProviderResponseError";
  }
}

/**
 * Phase 27 §7 -- distinct, provider-agnostic error categories so a 401
 * ("your key is bad, reconnect it") is never collapsed into the same
 * bucket as a 403 ("your plan/billing doesn't allow this") or a 404
 * ("that model isn't available to you"), the way everything but
 * rate-limit/outage previously fell into the generic
 * `MalformedProviderResponseError`. Any future non-Anthropic adapter
 * should map its own SDK's equivalent status codes onto these same four
 * classes, not invent new ones per provider.
 */
export class ProviderAuthenticationError extends Error {
  constructor(diagnostic?: string) {
    super(withProviderDiagnostic("Your AI provider credential is invalid or has been revoked. Reconnect it in Settings.", diagnostic));
    this.name = "ProviderAuthenticationError";
  }
}

export class ProviderPermissionError extends Error {
  constructor(diagnostic?: string) {
    super(withProviderDiagnostic("Your AI provider account doesn't have permission for this -- check your plan, billing, or model access.", diagnostic));
    this.name = "ProviderPermissionError";
  }
}

export class ProviderModelNotFoundError extends Error {
  constructor(diagnostic?: string) {
    super(withProviderDiagnostic("The configured AI model isn't available on this account.", diagnostic));
    this.name = "ProviderModelNotFoundError";
  }
}

export class ProviderInvalidRequestError extends Error {
  constructor(diagnostic?: string) {
    super(withProviderDiagnostic("Spensa sent an invalid request to the AI provider.", diagnostic));
    this.name = "ProviderInvalidRequestError";
  }
}

export class NoProviderConfiguredError extends Error {
  constructor(message = "Connect an AI provider in Settings to start using Spensa.") {
    super(message);
    this.name = "NoProviderConfiguredError";
  }
}

/**
 * Distinct from `NoProviderConfiguredError` (which means "nothing is
 * connected yet"): this means "this specific provider isn't buildable yet
 * in this release" (Phase 17 locked decision #1 -- OpenAI/Google/
 * OpenRouter/Other are on the approved roster but have no adapter). Thrown
 * by `buildAdapterForProvider` for any provider outside
 * `IMPLEMENTED_PROVIDERS`; the settings UI must never let a user reach
 * this path at all (those roster cards are disabled/"Coming soon"), so
 * this is a defense-in-depth, server-side backstop, not the primary
 * enforcement.
 */
export class ProviderNotImplementedError extends Error {
  constructor(provider: string) {
    super(`${provider} isn't available to connect yet. Coming soon.`);
    this.name = "ProviderNotImplementedError";
  }
}

/**
 * Typed configuration failure for the managed (platform-funded) provider
 * source. Deliberately carries only a stable code -- never an env value, a
 * key fragment or a raw adapter/SDK message -- so it is safe to return from
 * resolution and to surface in logs.
 */
export type ManagedAiConfigurationErrorCode = "missing_api_key" | "unsupported_provider" | "adapter_construction_failed";

export class ManagedAiConfigurationError extends Error {
  readonly code: ManagedAiConfigurationErrorCode;

  constructor(code: ManagedAiConfigurationErrorCode) {
    super(
      code === "missing_api_key"
        ? "Managed AI is enabled but no platform API key is configured."
        : code === "unsupported_provider"
          ? "Managed AI is configured with a provider that has no adapter."
          : "Managed AI is configured but its provider adapter could not be constructed.",
    );
    this.name = "ManagedAiConfigurationError";
    this.code = code;
  }
}
