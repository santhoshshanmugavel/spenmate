import OpenAI from "openai";
import {
  MalformedProviderResponseError,
  ProviderInvalidRequestError,
  ProviderModelNotFoundError,
  ProviderOutageError,
  ProviderRateLimitError,
  toolResultAsUserText,
} from "../provider.js";
import type { AiEvent, AiProviderAdapter, ChatMessage, ToolDefinition } from "../provider.js";

/**
 * Platform-default provider: OpenCode Go (OpenAI-compatible Chat
 * Completions). Used only when a user has NOT connected their own key
 * (see resolver.ts) -- BYOK always wins. The key is a server-only env var
 * (`OPENCODE_API_KEY`); the model is `OPENCODE_MODEL`.
 */
export const OPENCODE_BASE_URL = "https://opencode.ai/inference/go/openai/v1";
const DEFAULT_OPENCODE_MODEL = "deepseek-v4.1-flash";

const OPENCODE_TIMEOUT_MS = 45_000;

function resolveModel(): string {
  return process.env.OPENCODE_MODEL?.trim() || DEFAULT_OPENCODE_MODEL;
}

export class OpenCodeAdapter implements AiProviderAdapter {
  provider = "openai" as const; // wire-compatible; never persisted as a user credential
  private client: OpenAI;

  /** `sessionId`: the conversation UUID. OpenCode rejects requests without a stable `x-opencode-session` (400 MissingSessionID). */
  constructor(apiKey: string, sessionId: string) {
    // Bounds connect/first-byte wait (SDK default is 10 min x 2 retries). The timer is cleared once headers arrive, so a mid-stream stall is NOT bounded -- the route needs maxDuration (follow-up).
    this.client = new OpenAI({ apiKey, baseURL: OPENCODE_BASE_URL, timeout: OPENCODE_TIMEOUT_MS, maxRetries: 1, defaultHeaders: { "User-Agent": "spencare-spensa/1.0", "x-opencode-session": sessionId } });
  }

  async validateKey(): Promise<{ valid: boolean; error?: string }> {
    // The platform key is never user-supplied, so there is nothing to validate.
    return { valid: true };
  }

  async *chat(messages: ChatMessage[], tools: ToolDefinition[], system?: string): AsyncIterable<AiEvent> {
    try {
      // Tool results are replayed as user turns: the orchestrator stores the
      // assistant's call as plain text, so a native `tool` role message would
      // have no matching `tool_calls` and Chat Completions would reject it.
      const input: OpenAI.Chat.ChatCompletionMessageParam[] = messages.map((m) =>
        m.role === "tool"
          ? { role: "user", content: toolResultAsUserText(m) }
          : { role: m.role, content: m.content },
      );
      if (system) input.unshift({ role: "system", content: system });

      const stream = await this.client.chat.completions.create({
        model: resolveModel(),
        messages: input,
        tools: tools.length
          ? tools.map((t) => ({ type: "function" as const, function: { name: t.name, description: t.description, parameters: t.inputSchema } }))
          : undefined,
        stream: true,
      });

      const calls = new Map<number, { id: string; name: string; args: string }>();
      for await (const chunk of stream) {
        const delta = chunk.choices[0]?.delta;
        if (delta?.content) yield { type: "text_delta", text: delta.content };
        for (const tc of delta?.tool_calls ?? []) {
          const cur = calls.get(tc.index) ?? { id: "", name: "", args: "" };
          if (tc.id) cur.id = tc.id;
          if (tc.function?.name) cur.name = tc.function.name;
          if (tc.function?.arguments) cur.args += tc.function.arguments;
          calls.set(tc.index, cur);
        }
      }
      for (const c of calls.values()) {
        let args: Record<string, unknown> = {};
        try {
          args = JSON.parse(c.args || "{}") as Record<string, unknown>;
        } catch {
          args = {}; // orchestration's schema validation rejects the empty call
        }
        yield { type: "tool_call", id: c.id, name: c.name, arguments: args };
      }
      yield { type: "message_stop" };
    } catch (err) {
      if (err instanceof OpenAI.RateLimitError) throw new ProviderRateLimitError();
      // 401/402/403 here mean OUR platform key/allowance, not the user's: show an outage, not "reconnect your key".
      if (err instanceof OpenAI.AuthenticationError || err instanceof OpenAI.PermissionDeniedError) throw new ProviderOutageError();
      if (err instanceof OpenAI.NotFoundError) throw new ProviderModelNotFoundError(); // fixed text: never forward the platform provider's body or model name
      if (err instanceof OpenAI.BadRequestError || err instanceof OpenAI.UnprocessableEntityError) throw new ProviderInvalidRequestError();
      if (err instanceof OpenAI.APIConnectionError || err instanceof OpenAI.InternalServerError) throw new ProviderOutageError();
      if (err instanceof OpenAI.APIError) {
        if (err.status === 402) throw new ProviderOutageError();
        throw new MalformedProviderResponseError();
      }
      throw err;
    }
  }
}
