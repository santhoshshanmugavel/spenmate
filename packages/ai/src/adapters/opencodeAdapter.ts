import OpenAI from "openai";
import {
  MalformedProviderResponseError,
  ProviderAuthenticationError,
  ProviderInvalidRequestError,
  ProviderModelNotFoundError,
  ProviderOutageError,
  ProviderPermissionError,
  ProviderRateLimitError,
} from "../provider.js";
import type { AiEvent, AiProviderAdapter, ChatMessage, ToolDefinition } from "../provider.js";

/** OpenCode Console base URL for the OpenAI-compatible Chat Completions endpoint. */
export const OPENCODE_CONSOLE_CHAT_BASE_URL = "https://opencode.ai/inference/openai/v1";

/** Default managed model on OpenCode Console; override with OPENCODE_MANAGED_MODEL env var. */
export const DEFAULT_OPENCODE_MANAGED_MODEL = "minimax-m3.1-flash";

type ToolCallBuffer = {
  id: string;
  name: string;
  argumentsJson: string;
};

/**
 * Converts Spensa's ChatMessage array to OpenAI Chat Completions messages.
 *
 * The orchestrator represents an assistant tool call in-flight as a plain
 * text message `[called tool X]` followed by a tool-result message. Chat
 * Completions requires the preceding assistant message to carry a
 * `tool_calls` array correlated by ID. This function peeks one message ahead
 * to synthesise the proper `tool_calls` shape from the available tool
 * result metadata, keeping the orchestrator's existing message format intact.
 */
function toOpenAIMessages(
  messages: ChatMessage[],
  system?: string,
): OpenAI.ChatCompletionMessageParam[] {
  const result: OpenAI.ChatCompletionMessageParam[] = [];

  if (system) {
    result.push({ role: "system", content: system });
  }

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (!msg) continue;

    if (msg.role === "user") {
      result.push({ role: "user", content: msg.content });
    } else if (msg.role === "assistant") {
      const nextMsg = messages[i + 1];
      if (nextMsg && nextMsg.role === "tool" && nextMsg.toolCallId) {
        // Synthesize a proper tool_calls assistant message so Chat
        // Completions receives a correlated assistant→tool pair.
        // Arguments are not stored in the placeholder; "{}" is safe for
        // history replay since the tool was already executed.
        result.push({
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: nextMsg.toolCallId,
              type: "function",
              function: { name: nextMsg.toolName ?? "unknown", arguments: "{}" },
            },
          ],
        });
      } else {
        result.push({ role: "assistant", content: msg.content });
      }
    } else if (msg.role === "tool") {
      result.push({
        role: "tool",
        tool_call_id: msg.toolCallId ?? "",
        content: msg.content,
      });
    }
  }

  return result;
}

/**
 * Managed-path AI adapter: routes through OpenCode Console's
 * OpenAI-compatible Chat Completions endpoint.
 *
 * Uses Chat Completions API (not Responses), which is what models like
 * MiniMax M3.1 Flash require. The separate OpenAiAdapter (which uses the
 * Responses API) handles BYOK OpenAI keys and is completely unaffected.
 *
 * The `provider` field is set to `"openai"` as the protocol identifier —
 * this adapter is never registered as a user-facing BYOK provider;
 * buildAdapterForProvider never creates it. It exists only as the
 * platform-managed Spensa AI path in resolveDefaultAdapter.
 */
export class OpenCodeAdapter implements AiProviderAdapter {
  provider = "openai" as const;
  private client: OpenAI;
  private model: string;
  private baseURL: string;

  constructor(apiKey: string, model: string, baseURL: string) {
    this.client = new OpenAI({ apiKey, baseURL });
    this.model = model;
    this.baseURL = baseURL;
  }

  async validateKey(key: string): Promise<{ valid: boolean; error?: string }> {
    // The managed key is operator-set and never validated through the BYOK
    // flow. This method satisfies the AiProviderAdapter interface but will
    // not be called in production for the managed path.
    try {
      const client = new OpenAI({ apiKey: key, baseURL: this.baseURL });
      await client.models.list();
      return { valid: true };
    } catch (err) {
      if (err instanceof OpenAI.AuthenticationError) {
        return { valid: false, error: err.message };
      }
      const detail = err instanceof Error ? err.message : String(err);
      return { valid: false, error: `provider_error: ${detail}` };
    }
  }

  async *chat(messages: ChatMessage[], tools: ToolDefinition[], system?: string): AsyncIterable<AiEvent> {
    const openaiMessages = toOpenAIMessages(messages, system);
    const openaiTools: OpenAI.ChatCompletionTool[] = tools.map((t) => ({
      type: "function",
      function: {
        name: t.name,
        description: t.description,
        parameters: t.inputSchema as OpenAI.FunctionParameters,
      },
    }));

    try {
      const stream = await this.client.chat.completions.create({
        model: this.model,
        messages: openaiMessages,
        tools: openaiTools.length > 0 ? openaiTools : undefined,
        // Prevents the model from returning multiple tool calls in a single
        // response. The orchestrator writes each tool call as a separate
        // assistant→tool pair in the in-memory and DB message history; a
        // parallel batch from one response would require grouping them into
        // one assistant message on replay, which the current design cannot
        // do. Sequential calls (one per response) avoid this entirely.
        parallel_tool_calls: openaiTools.length > 0 ? false : undefined,
        stream: true,
      });

      const toolCallBuffers = new Map<number, ToolCallBuffer>();

      for await (const chunk of stream) {
        const choice = chunk.choices[0];
        if (!choice) continue;

        if (choice.delta.content) {
          yield { type: "text_delta", text: choice.delta.content };
        }

        for (const tcDelta of choice.delta.tool_calls ?? []) {
          const existing = toolCallBuffers.get(tcDelta.index);
          if (!existing) {
            toolCallBuffers.set(tcDelta.index, {
              id: tcDelta.id ?? "",
              name: tcDelta.function?.name ?? "",
              argumentsJson: tcDelta.function?.arguments ?? "",
            });
          } else {
            if (tcDelta.id) existing.id = tcDelta.id;
            if (tcDelta.function?.name) existing.name = tcDelta.function.name;
            if (tcDelta.function?.arguments) existing.argumentsJson += tcDelta.function.arguments;
          }
        }

        if (choice.finish_reason === "tool_calls") {
          yield* flushToolCalls(toolCallBuffers);
          toolCallBuffers.clear();
        }
      }

      // Defensive flush: in case finish_reason was not "tool_calls" but
      // the model still returned tool call deltas (non-compliant provider).
      if (toolCallBuffers.size > 0) {
        yield* flushToolCalls(toolCallBuffers);
      }

      yield { type: "message_stop" };
    } catch (err) {
      if (err instanceof OpenAI.RateLimitError) {
        throw new ProviderRateLimitError();
      }
      if (err instanceof OpenAI.AuthenticationError) {
        throw new ProviderAuthenticationError(err.message);
      }
      if (err instanceof OpenAI.PermissionDeniedError) {
        throw new ProviderPermissionError(err.message);
      }
      if (err instanceof OpenAI.NotFoundError) {
        throw new ProviderModelNotFoundError(err.message);
      }
      if (err instanceof OpenAI.BadRequestError || err instanceof OpenAI.UnprocessableEntityError) {
        throw new ProviderInvalidRequestError(err.message);
      }
      if (err instanceof OpenAI.APIConnectionError || err instanceof OpenAI.InternalServerError) {
        throw new ProviderOutageError();
      }
      if (err instanceof OpenAI.APIError) {
        throw new MalformedProviderResponseError(err.message);
      }
      throw err;
    }
  }
}

function* flushToolCalls(buffers: Map<number, ToolCallBuffer>): Generator<AiEvent> {
  for (const [, buf] of [...buffers.entries()].sort(([a], [b]) => a - b)) {
    let args: Record<string, unknown> = {};
    try {
      args = JSON.parse(buf.argumentsJson) as Record<string, unknown>;
    } catch {
      args = {};
    }
    yield { type: "tool_call", id: buf.id, name: buf.name, arguments: args };
  }
}
