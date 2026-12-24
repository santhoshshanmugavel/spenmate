/**
 * Provider abstraction (ai-architecture.md §1). Orchestration code is
 * written entirely against this interface -- it never imports a provider
 * SDK directly (dependency-cruiser enforces this, see .dependency-
 * cruiser.cjs). Only files under `adapters/` may import a provider SDK.
 */

export type AiProviderName = "anthropic" | "openai" | "google" | "openrouter" | "other";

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
  /** Present only on a "tool" role message -- which tool call this result answers. Kept for persistence/correlation; no adapter sends it to a provider (see toolResultAsUserText). */
  toolCallId?: string;
  /** Present only on a "tool" role message -- the name of the tool that was called; used as the label in toolResultAsUserText. */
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

export class ProviderOutageError extends Error {
  constructor(message = "Spensa is unavailable right now.") {
    super(message);
    this.name = "ProviderOutageError";
  }
}

export class ProviderRateLimitError extends Error {
  constructor(message = "Spensa is receiving a lot of requests right now. Please wait a moment and try again.") {
    super(message);
    this.name = "ProviderRateLimitError";
  }
}

export class MalformedProviderResponseError extends Error {
  constructor(message = "Spensa received an unexpected response and could not continue.") {
    super(message);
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
  constructor(message = "Your AI provider credential is invalid or has been revoked. Reconnect it in Settings.") {
    super(message);
    this.name = "ProviderAuthenticationError";
  }
}

export class ProviderPermissionError extends Error {
  constructor(message = "Your AI provider account doesn't have permission for this -- check your plan, billing, or model access.") {
    super(message);
    this.name = "ProviderPermissionError";
  }
}

export class ProviderModelNotFoundError extends Error {
  constructor(message = "The configured AI model isn't available on this account.") {
    super(message);
    this.name = "ProviderModelNotFoundError";
  }
}

export class ProviderInvalidRequestError extends Error {
  constructor(message = "Spensa sent an invalid request to the AI provider.") {
    super(message);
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
 * The orchestrator replays a tool call to the provider only as the plain
 * assistant text `[called tool X]` (the structured call is never sent -- not
 * in-turn, and persisted `tool_call` rows are dropped from history). A
 * provider-native tool-result item (OpenAI `function_call_output`, Gemini
 * `functionResponse`) therefore has no matching native call and is rejected.
 * Every adapter renders the result as a user turn instead, with this one
 * shared wording.
 *
 * DECISION (owner, Prompt 10; conditional on the live smoke test in
 * docs/default-ai-live-smoke-test.md): text replay is accepted for this release
 * candidate instead of provider-native tool-call replay. Known limitations:
 *  - the model is not shown tool-call ids or arguments (same-named calls are
 *    distinguishable only by order);
 *  - results arrive in the `user` role: they are Privacy-Mode masked, secret-
 *    scanned and JSON-escaped, and the system prompt marks "Result of tool"
 *    turns as untrusted DATA, but they are still model-visible text; writes
 *    stay propose-only and need UI confirmation;
 *  - the model may imitate the literal `[called tool X]` text instead of
 *    emitting a structured call (unverified live);
 *  - answer quality versus native replay is unmeasured.
 * Revisit with native replay if the live test shows rejection or imitation.
 */
export function toolResultAsUserText(m: ChatMessage): string {
  return `Result of tool ${m.toolName ?? "call"}:\n${m.content}`;
}
