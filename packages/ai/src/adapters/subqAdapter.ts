import OpenAI from "openai";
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
 * SubQ (Subquadratic) managed-provider adapter.
 *
 * API CONTRACT: https://docs.subq.ai/endpoints/chat-completions-api/
 * SubQ exposes an OpenAI-compatible Chat Completions endpoint at
 * https://api.subq.ai/v1. Unlike OpenAiAdapter (which uses the Responses
 * API), SubQ supports only Chat Completions -- this adapter uses
 * client.chat.completions.create({ stream: true }) accordingly.
 *
 * Verified capabilities (subq-savant-1.4): streaming, tool calls,
 * tool streaming. Temperature: SubQ only accepts 1; omitted here so the
 * provider uses its default. Reasoning: SubQ always reasons; the
 * encrypted trace is not surfaced to callers (we have no decryption key
 * and it carries no user-readable content).
 *
 * MANAGED-ONLY: instantiated exclusively by resolveManagedProviderSource
 * when SUBQ_API_KEY is present. The key comes from process.env.SUBQ_API_KEY
 * server-side only; never exposed to any client bundle, log, telemetry,
 * or error response.
 *
 * WIRED: resolveManagedProviderSource routes to this adapter whenever
 * SUBQ_API_KEY is configured and no incompatible provider override is set.
 * Customer-data activation remains gated on
 * independent SEC-14 sign-off and Subquadratic's written authorization for
 * financial data.
 */

const DEFAULT_SUBQ_MODEL = "subq-savant-1.4";
const SUBQ_BASE_URL = "https://api.subq.ai/v1";

function resolveModel(): string {
  return process.env.SUBQ_MODEL?.trim() || DEFAULT_SUBQ_MODEL;
}

export class SubqAdapter implements AiProviderAdapter {
  provider = "subq" as const;
  private client: OpenAI;

  constructor(apiKey: string) {
    this.client = new OpenAI({ apiKey, baseURL: SUBQ_BASE_URL });
  }

  /**
   * Validates a SubQ API key by calling GET /v1/models (authenticated,
   * essentially free, model-name-independent). Uses this.client so tests
   * can inject a mock client via the same (adapter as any).client pattern
   * as the other adapters. The key parameter is accepted for interface
   * conformity; SubQ is managed-only so BYOK rotation is not expected.
   */
  async validateKey(_key: string): Promise<{ valid: boolean; error?: string }> {
    try {
      await this.client.models.list();
      return { valid: true };
    } catch (err) {
      if (err instanceof OpenAI.AuthenticationError) {
        return { valid: false, error: `authentication_failed (${safeProviderDiagnostic(err) ?? "no status"})` };
      }
      return { valid: false, error: `provider_error (not a key problem): ${safeProviderDiagnostic(err) ?? "unknown status"}` };
    }
  }

  async *chat(messages: ChatMessage[], tools: ToolDefinition[], system?: string): AsyncIterable<AiEvent> {
    try {
      const chatMessages: OpenAI.Chat.ChatCompletionMessageParam[] = [];

      if (system) {
        chatMessages.push({ role: "system", content: system });
      }

      for (const m of messages) {
        if (m.role === "tool") {
          chatMessages.push({
            role: "tool",
            tool_call_id: m.toolCallId ?? "",
            content: m.content,
          });
        } else {
          chatMessages.push({ role: m.role, content: m.content });
        }
      }

      const chatTools: OpenAI.Chat.ChatCompletionTool[] = tools.map((t) => ({
        type: "function",
        function: {
          name: t.name,
          description: t.description,
          parameters: t.inputSchema as Record<string, unknown>,
        },
      }));

      // Accumulate streaming tool-call deltas by index before yielding.
      // SubQ streams function arguments across multiple chunks keyed by
      // delta.tool_calls[n].index; we must join them before JSON.parse.
      const pendingToolCalls = new Map<number, { id: string; name: string; argsRaw: string }>();

      const stream = await this.client.chat.completions.create({
        model: resolveModel(),
        messages: chatMessages,
        tools: chatTools.length > 0 ? chatTools : undefined,
        stream: true,
      });

      for await (const chunk of stream) {
        const delta = chunk.choices[0]?.delta;
        if (!delta) continue;

        if (delta.content) {
          yield { type: "text_delta", text: delta.content };
        }

        if (delta.tool_calls) {
          for (const tc of delta.tool_calls) {
            const idx = tc.index;
            if (!pendingToolCalls.has(idx)) {
              pendingToolCalls.set(idx, { id: "", name: "", argsRaw: "" });
            }
            const pending = pendingToolCalls.get(idx)!;
            if (tc.id) pending.id = tc.id;
            if (tc.function?.name) pending.name = tc.function.name;
            if (tc.function?.arguments) pending.argsRaw += tc.function.arguments;
          }
        }

        // Flush completed tool calls when the finish_reason signals them.
        if (chunk.choices[0]?.finish_reason === "tool_calls") {
          for (const [, tc] of pendingToolCalls) {
            let args: Record<string, unknown> = {};
            try {
              args = JSON.parse(tc.argsRaw) as Record<string, unknown>;
            } catch {
              // Malformed arguments surfaced as an empty call rather than
              // silently swallowed; orchestration's schema validation catches
              // the mismatch (same approach as OpenAiAdapter).
              args = {};
            }
            yield { type: "tool_call", id: tc.id, name: tc.name, arguments: args };
          }
          pendingToolCalls.clear();
        }
      }

      // Flush any tool calls that arrived without an explicit
      // finish_reason === "tool_calls" (defensive, provider variance).
      for (const [, tc] of pendingToolCalls) {
        let args: Record<string, unknown> = {};
        try {
          args = JSON.parse(tc.argsRaw) as Record<string, unknown>;
        } catch {
          args = {};
        }
        yield { type: "tool_call", id: tc.id, name: tc.name, arguments: args };
      }

      yield { type: "message_stop" };
    } catch (err) {
      // Mirror the exact same error taxonomy as OpenAiAdapter (the two
      // share the same OpenAI-SDK error classes since SubQ is compatible).
      if (err instanceof OpenAI.RateLimitError) {
        throw new ProviderRateLimitError();
      }
      if (err instanceof OpenAI.AuthenticationError) {
        throw new ProviderAuthenticationError(safeProviderDiagnostic(err));
      }
      if (err instanceof OpenAI.PermissionDeniedError) {
        throw new ProviderPermissionError(safeProviderDiagnostic(err));
      }
      if (err instanceof OpenAI.NotFoundError) {
        throw new ProviderModelNotFoundError(safeProviderDiagnostic(err));
      }
      if (err instanceof OpenAI.BadRequestError || err instanceof OpenAI.UnprocessableEntityError) {
        throw new ProviderInvalidRequestError(safeProviderDiagnostic(err));
      }
      if (err instanceof OpenAI.APIConnectionError || err instanceof OpenAI.InternalServerError) {
        throw new ProviderOutageError();
      }
      if (err instanceof OpenAI.APIError) {
        throw new MalformedProviderResponseError(safeProviderDiagnostic(err));
      }
      throw err;
    }
  }
}
