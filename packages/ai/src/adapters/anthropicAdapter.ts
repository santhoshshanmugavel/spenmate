import Anthropic from "@anthropic-ai/sdk";
import {
  MalformedProviderResponseError,
  ProviderAuthenticationError,
  ProviderInvalidRequestError,
  ProviderModelNotFoundError,
  ProviderOutageError,
  ProviderPermissionError,
  ProviderRateLimitError,
  safeProviderDiagnostic,
} from "../provider.js";
import type { AiEvent, AiProviderAdapter, ChatMessage, ToolDefinition } from "../provider.js";

/**
 * The one file in this package allowed to import a provider SDK
 * (ai-architecture.md §1: "Spensa's core orchestration logic never
 * imports an Anthropic, OpenAI, Google, or OpenRouter SDK directly --
 * only the Provider Abstraction does"). Enforced by
 * .dependency-cruiser.cjs, not just this comment.
 */
export class AnthropicAdapter implements AiProviderAdapter {
  provider = "anthropic" as const;
  private client: Anthropic;

  constructor(apiKey: string) {
    this.client = new Anthropic({ apiKey });
  }

  /**
   * A real defect found live: this used to catch every error type
   * (auth failure, unavailable model, network outage, rate limit -- see
   * `chat()`'s own taxonomy below, which this didn't share) into one
   * bucket and hand the raw SDK message straight to
   * `providerManagement.ts`'s `toSafeValidationMessage`, which classifies
   * by crude substring match ("invalid", "401", etc.). An `AuthenticationError`
   * genuinely contains those words -- but so does Anthropic's own
   * `invalid_request_error` type string, which is what a stale/renamed
   * model ID (unrelated to whether the key itself is valid) produces.
   * That collision reported a perfectly valid key as "invalid" while the
   * real fault was an outdated hardcoded model name. Now only a genuine
   * `Anthropic.AuthenticationError` is reported as a key problem; every
   * other error type is prefixed so it can never be mistaken for one.
   */
  async validateKey(key: string): Promise<{ valid: boolean; error?: string }> {
    try {
      const client = new Anthropic({ apiKey: key });
      await client.messages.create({
        model: "claude-haiku-4-5-20251001",
        max_tokens: 1,
        messages: [{ role: "user", content: "hi" }],
      });
      return { valid: true };
    } catch (err) {
      // SEC-14 Pass 4: never hand raw SDK text (which may embed the key,
      // PII or amounts) to the caller/logs -- stable codes plus an HTTP
      // status only. `providerManagement` classifies these fixed strings.
      if (err instanceof Anthropic.AuthenticationError) {
        return { valid: false, error: `authentication_failed (${safeProviderDiagnostic(err) ?? "no status"})` };
      }
      return { valid: false, error: `provider_error (not a key problem): ${safeProviderDiagnostic(err) ?? "unknown status"}` };
    }
  }

  async *chat(messages: ChatMessage[], tools: ToolDefinition[], system?: string): AsyncIterable<AiEvent> {
    try {
      const anthropicMessages = messages.map((m) => ({
        role: m.role === "tool" ? ("user" as const) : m.role,
        content: m.content,
      }));

      const anthropicTools = tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.inputSchema as Anthropic.Tool.InputSchema,
      }));

      const stream = this.client.messages.stream({
        model: "claude-sonnet-5",
        max_tokens: 1024,
        system,
        messages: anthropicMessages,
        tools: anthropicTools.length > 0 ? anthropicTools : undefined,
      });

      for await (const event of stream) {
        if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
          yield { type: "text_delta", text: event.delta.text };
        }
        if (event.type === "content_block_start" && event.content_block.type === "tool_use") {
          // Anthropic streams tool-call arguments incrementally; the SDK's
          // final message (below) carries the fully-assembled input, so
          // the incremental deltas here are intentionally not surfaced --
          // only the final, complete tool call is ever handed to
          // orchestration, never a partial/malformed argument object.
        }
      }

      const finalMessage = await stream.finalMessage();
      for (const block of finalMessage.content) {
        if (block.type === "tool_use") {
          yield { type: "tool_call", id: block.id, name: block.name, arguments: block.input as Record<string, unknown> };
        }
      }
      yield { type: "message_stop" };
    } catch (err) {
      rethrowClassifiedAnthropicError(err);
    }
  }
}

/**
 * Phase 27 §7: distinguish WHY the provider rejected the request -- never
 * collapse a bad/revoked key, a permission/billing problem, a missing model,
 * and a genuinely malformed response into one generic bucket. Anthropic's own
 * SDK already exposes exactly this status-code taxonomy as distinct classes;
 * this maps them onto Spensa's provider-agnostic equivalents (provider.ts).
 *
 * SEC-14 Pass 3: every typed error carries a stable class plus at most a
 * numeric HTTP status (`safeProviderDiagnostic`) -- never the raw SDK message,
 * which can echo request content, credentials or PII. Unrecognized errors are
 * re-thrown unchanged, exactly as before.
 */
function rethrowClassifiedAnthropicError(err: unknown): never {
  if (err instanceof Anthropic.RateLimitError) {
    throw new ProviderRateLimitError();
  }
  if (err instanceof Anthropic.AuthenticationError) {
    throw new ProviderAuthenticationError(safeProviderDiagnostic(err));
  }
  if (err instanceof Anthropic.PermissionDeniedError) {
    throw new ProviderPermissionError(safeProviderDiagnostic(err));
  }
  if (err instanceof Anthropic.NotFoundError) {
    throw new ProviderModelNotFoundError(safeProviderDiagnostic(err));
  }
  if (err instanceof Anthropic.BadRequestError || err instanceof Anthropic.UnprocessableEntityError) {
    throw new ProviderInvalidRequestError(safeProviderDiagnostic(err));
  }
  if (err instanceof Anthropic.APIConnectionError || err instanceof Anthropic.InternalServerError) {
    throw new ProviderOutageError();
  }
  if (err instanceof Anthropic.APIError) {
    throw new MalformedProviderResponseError(safeProviderDiagnostic(err));
  }
  throw err;
}

// ---------------------------------------------------------------------------
// Document (receipt) extraction
// ---------------------------------------------------------------------------

export interface AnthropicDocumentRequest {
  apiKey: string;
  mimeType: "image/png" | "image/jpeg" | "image/webp" | "image/gif" | "application/pdf";
  /** Base64-encoded document bytes. */
  data: string;
  prompt: string;
}

/**
 * Receipt/document extraction is NOT expressible through
 * `AiProviderAdapter`: its text-only `ChatMessage` content cannot carry an
 * image/document block. It therefore lives here, in the one layer allowed to
 * import a provider SDK (ai-architecture.md §1, enforced by
 * .dependency-cruiser.cjs), instead of leaking an SDK import into
 * orchestration code. Callers must run the outbound payload through the
 * guarded provider-request factory before calling this.
 *
 * Returns the first text block, or null when the provider returned none.
 */
export async function extractDocumentText(request: AnthropicDocumentRequest): Promise<string | null> {
  const client = new Anthropic({ apiKey: request.apiKey });
  try {
    const response = await client.messages.create({
      model: "claude-haiku-4-5-20251001",
      max_tokens: 2500,
      messages: [
        {
          role: "user",
          content: [
            request.mimeType === "application/pdf"
              ? { type: "document", source: { type: "base64", media_type: request.mimeType, data: request.data } }
              : { type: "image", source: { type: "base64", media_type: request.mimeType, data: request.data } },
            { type: "text", text: request.prompt },
          ],
        },
      ],
    });
    const textBlock = response.content.find((block) => block.type === "text");
    return textBlock && textBlock.type === "text" ? textBlock.text : null;
  } catch (err) {
    // Same sanitized taxonomy as chat: no raw SDK message reaches the caller.
    rethrowClassifiedAnthropicError(err);
  }
}
