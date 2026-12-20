import { describe, expect, it, vi } from "vitest";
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

/**
 * SubqAdapter tests: Chat Completions streaming, error taxonomy, tool
 * call accumulation, and credential safety. All requests/responses use
 * synthetic data -- no SubQ API calls, no real credentials, no customer
 * data.
 *
 * SubQ differs from OpenAiAdapter in one structural way: it uses Chat
 * Completions (client.chat.completions.create), not the Responses API.
 * Tool-call arguments arrive as streaming deltas keyed by index and must
 * be accumulated before JSON.parse; these tests verify that behaviour.
 */

const FAKE_HEADERS = new Headers();

// ── helpers ──────────────────────────────────────────────────────────────────

function makeChatChunk(content: string | null, finishReason: string | null = null): OpenAI.Chat.ChatCompletionChunk {
  return {
    id: "chunk-1",
    object: "chat.completion.chunk",
    created: 0,
    model: "subq-savant-1.4",
    choices: [{ index: 0, delta: { content, role: undefined }, finish_reason: finishReason as never, logprobs: null }],
  };
}

function makeToolChunk(
  index: number,
  id: string | undefined,
  name: string | undefined,
  argumentsFrag: string,
  finishReason: string | null = null,
): OpenAI.Chat.ChatCompletionChunk {
  return {
    id: "chunk-tool",
    object: "chat.completion.chunk",
    created: 0,
    model: "subq-savant-1.4",
    choices: [
      {
        index: 0,
        delta: {
          content: null,
          role: undefined,
          tool_calls: [
            {
              index,
              id,
              type: "function" as const,
              function: { name, arguments: argumentsFrag },
            },
          ],
        },
        finish_reason: finishReason as never,
        logprobs: null,
      },
    ],
  };
}

async function* asyncChunks(chunks: OpenAI.Chat.ChatCompletionChunk[]) {
  for (const c of chunks) yield c;
}

function mockChatThrows(error: unknown) {
  return {
    chat: {
      completions: {
        create: vi.fn(async () => {
          throw error;
        }),
      },
    },
    models: { list: vi.fn() },
  };
}

function mockChatStream(chunks: OpenAI.Chat.ChatCompletionChunk[]) {
  return {
    chat: {
      completions: {
        create: vi.fn(async () => asyncChunks(chunks)),
      },
    },
    models: { list: vi.fn() },
  };
}

async function drainChat(injectClient: unknown) {
  const { SubqAdapter } = await import("./subqAdapter.js");
  const adapter = new SubqAdapter("test-key");
  (adapter as unknown as { client: unknown }).client = injectClient;
  const events = [];
  for await (const ev of adapter.chat([{ role: "user", content: "hi" }], [], undefined)) {
    events.push(ev);
  }
  return events;
}

// ── construction ─────────────────────────────────────────────────────────────

describe("SubqAdapter construction", () => {
  it("initializes with provider = subq", async () => {
    const { SubqAdapter } = await import("./subqAdapter.js");
    const adapter = new SubqAdapter("sk-test");
    expect(adapter.provider).toBe("subq");
  });

  it("throws when constructed with an empty key", async () => {
    const { SubqAdapter } = await import("./subqAdapter.js");
    // openai package validates the key format synchronously in constructor
    expect(() => new SubqAdapter("")).toThrow();
  });
});

// ── validateKey ──────────────────────────────────────────────────────────────

describe("SubqAdapter.validateKey", () => {
  it("returns valid: true when models.list succeeds", async () => {
    const { SubqAdapter } = await import("./subqAdapter.js");
    const adapter = new SubqAdapter("sk-test");
    (adapter as unknown as { client: { models: unknown } }).client.models = {
      list: vi.fn(async () => ({ data: [] })),
    };
    const result = await adapter.validateKey("sk-valid");
    expect(result.valid).toBe(true);
  });

  it("returns valid: false with stable authentication_failed code on 401", async () => {
    const { SubqAdapter } = await import("./subqAdapter.js");
    const adapter = new SubqAdapter("sk-test");
    const err = new OpenAI.AuthenticationError(401, { type: "authentication_error", message: "invalid api key sk-realkey" }, undefined, FAKE_HEADERS);
    (adapter as unknown as { client: { models: unknown } }).client.models = {
      list: vi.fn(async () => { throw err; }),
    };
    const result = await adapter.validateKey("sk-bad");
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/authentication_failed/);
    // raw SDK message text must never appear in the returned error string
    expect(result.error).not.toMatch(/sk-realkey/);
    expect(result.error).not.toMatch(/invalid api key/);
  });

  it("returns valid: false with stable provider_error prefix on non-auth failure", async () => {
    const { SubqAdapter } = await import("./subqAdapter.js");
    const adapter = new SubqAdapter("sk-test");
    const err = new OpenAI.InternalServerError(500, { type: "server_error", message: "internal server meltdown" }, undefined, FAKE_HEADERS);
    (adapter as unknown as { client: { models: unknown } }).client.models = {
      list: vi.fn(async () => { throw err; }),
    };
    const result = await adapter.validateKey("sk-test");
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/provider_error \(not a key problem\)/);
    // raw SDK message must never appear
    expect(result.error).not.toMatch(/internal server meltdown/);
  });
});

// ── chat error taxonomy ───────────────────────────────────────────────────────

describe("SubqAdapter.chat — error classification", () => {
  it("maps a 401 to ProviderAuthenticationError", async () => {
    const err = new OpenAI.AuthenticationError(401, { type: "authentication_error", message: "invalid api key" }, undefined, FAKE_HEADERS);
    await expect(drainChat(mockChatThrows(err))).rejects.toThrow(ProviderAuthenticationError);
  });

  it("maps a 403 to ProviderPermissionError", async () => {
    const err = new OpenAI.PermissionDeniedError(403, { type: "permission_error", message: "no access" }, undefined, FAKE_HEADERS);
    await expect(drainChat(mockChatThrows(err))).rejects.toThrow(ProviderPermissionError);
  });

  it("maps a 404 to ProviderModelNotFoundError", async () => {
    const err = new OpenAI.NotFoundError(404, { type: "not_found_error", message: "model not found" }, undefined, FAKE_HEADERS);
    await expect(drainChat(mockChatThrows(err))).rejects.toThrow(ProviderModelNotFoundError);
  });

  it("maps a 400 to ProviderInvalidRequestError", async () => {
    const err = new OpenAI.BadRequestError(400, { type: "invalid_request_error", message: "bad request" }, undefined, FAKE_HEADERS);
    await expect(drainChat(mockChatThrows(err))).rejects.toThrow(ProviderInvalidRequestError);
  });

  it("maps a 422 to ProviderInvalidRequestError", async () => {
    const err = new OpenAI.UnprocessableEntityError(422, { type: "invalid_request_error", message: "unprocessable" }, undefined, FAKE_HEADERS);
    await expect(drainChat(mockChatThrows(err))).rejects.toThrow(ProviderInvalidRequestError);
  });

  it("maps a 429 to ProviderRateLimitError", async () => {
    const err = new OpenAI.RateLimitError(429, { type: "rate_limit_error", message: "rate limited" }, undefined, FAKE_HEADERS);
    await expect(drainChat(mockChatThrows(err))).rejects.toThrow(ProviderRateLimitError);
  });

  it("maps a 500 to ProviderOutageError", async () => {
    const err = new OpenAI.InternalServerError(500, { type: "server_error", message: "internal error" }, undefined, FAKE_HEADERS);
    await expect(drainChat(mockChatThrows(err))).rejects.toThrow(ProviderOutageError);
  });

  it("maps an APIConnectionError to ProviderOutageError", async () => {
    const err = new OpenAI.APIConnectionError({ message: "ECONNREFUSED" });
    await expect(drainChat(mockChatThrows(err))).rejects.toThrow(ProviderOutageError);
  });

  it("maps an unrecognised APIError to MalformedProviderResponseError", async () => {
    const err = new OpenAI.APIError(418, { type: "unknown_error", message: "teapot" }, undefined, FAKE_HEADERS);
    await expect(drainChat(mockChatThrows(err))).rejects.toThrow(MalformedProviderResponseError);
  });

  it("re-throws non-OpenAI errors without wrapping", async () => {
    const err = new TypeError("not an openai error");
    await expect(drainChat(mockChatThrows(err))).rejects.toThrow(TypeError);
  });
});

// ── error messages never expose credentials or provider payloads ─────────────

describe("SubqAdapter error messages — credential safety (SEC-14)", () => {
  it("ProviderAuthenticationError message does not echo raw provider text or credential fragments", async () => {
    const err = new OpenAI.AuthenticationError(401, { type: "authentication_error", message: "invalid api key sk-secret123" }, undefined, FAKE_HEADERS);
    try {
      await drainChat(mockChatThrows(err));
      expect.fail("should have thrown");
    } catch (e) {
      // Our stable message is allowed to include "invalid" (it says "credential is invalid");
      // what must NOT appear is the raw SDK message text or any credential fragment.
      expect((e as Error).message).not.toMatch(/sk-secret123/);
      expect((e as Error).message).not.toMatch(/invalid api key/i);
    }
  });

  it("ProviderRateLimitError message does not echo provider text", async () => {
    const err = new OpenAI.RateLimitError(429, { type: "rate_limit_error", message: "quota exceeded for user=xyz@secret.com" }, undefined, FAKE_HEADERS);
    try {
      await drainChat(mockChatThrows(err));
      expect.fail("should have thrown");
    } catch (e) {
      expect((e as Error).message).not.toMatch(/xyz@secret\.com/);
    }
  });
});

// ── streaming text ────────────────────────────────────────────────────────────

describe("SubqAdapter.chat — streaming text", () => {
  it("yields text_delta events for each content chunk and message_stop at end", async () => {
    const chunks = [
      makeChatChunk("Hello"),
      makeChatChunk(", "),
      makeChatChunk("world"),
      makeChatChunk(null, "stop"),
    ];
    const events = await drainChat(mockChatStream(chunks));
    const textEvents = events.filter((e) => e.type === "text_delta");
    expect(textEvents).toHaveLength(3);
    expect(textEvents.map((e) => (e as { text: string }).text).join("")).toBe("Hello, world");
    expect(events.at(-1)?.type).toBe("message_stop");
  });

  it("skips chunks with null content without error", async () => {
    const chunks = [makeChatChunk(null), makeChatChunk("hi"), makeChatChunk(null, "stop")];
    const events = await drainChat(mockChatStream(chunks));
    const textEvents = events.filter((e) => e.type === "text_delta");
    expect(textEvents).toHaveLength(1);
  });

  it("includes system prompt in messages without yielding it", async () => {
    const { SubqAdapter } = await import("./subqAdapter.js");
    const adapter = new SubqAdapter("test-key");
    let capturedMessages: unknown[] = [];
    const fakeClient = {
      chat: {
        completions: {
          create: vi.fn(async (params: { messages: unknown[] }) => {
            capturedMessages = params.messages;
            return asyncChunks([makeChatChunk(null, "stop")]);
          }),
        },
      },
    };
    (adapter as unknown as { client: unknown }).client = fakeClient;
    const gen = adapter.chat([{ role: "user", content: "hello" }], [], "You are Spensa.");
    for await (const _ of gen) {
      /* drain */
    }
    expect(capturedMessages[0]).toMatchObject({ role: "system", content: "You are Spensa." });
    expect(capturedMessages[1]).toMatchObject({ role: "user", content: "hello" });
  });
});

// ── tool call accumulation ────────────────────────────────────────────────────

describe("SubqAdapter.chat — tool call streaming", () => {
  it("accumulates streamed argument fragments and yields a single tool_call event", async () => {
    const chunks = [
      makeToolChunk(0, "call-1", "getBalance", '{"ac'),
      makeToolChunk(0, undefined, undefined, 'count":"checking"}'),
      makeToolChunk(0, undefined, undefined, "", "tool_calls"),
      makeChatChunk(null, "stop"),
    ];
    const events = await drainChat(mockChatStream(chunks));
    const toolEvents = events.filter((e) => e.type === "tool_call");
    expect(toolEvents).toHaveLength(1);
    const tc = toolEvents[0] as { type: "tool_call"; id: string; name: string; arguments: Record<string, unknown> };
    expect(tc.id).toBe("call-1");
    expect(tc.name).toBe("getBalance");
    expect(tc.arguments).toEqual({ account: "checking" });
  });

  it("handles multiple parallel tool calls (different indexes)", async () => {
    const chunks = [
      makeToolChunk(0, "call-a", "getBalance", '{"account":"checking"}'),
      makeToolChunk(1, "call-b", "getGoals", '{"limit":5}'),
      makeToolChunk(0, undefined, undefined, "", "tool_calls"),
      makeChatChunk(null, "stop"),
    ];
    const events = await drainChat(mockChatStream(chunks));
    const toolEvents = events.filter((e) => e.type === "tool_call");
    expect(toolEvents).toHaveLength(2);
    const names = toolEvents.map((e) => (e as { name: string }).name);
    expect(names).toContain("getBalance");
    expect(names).toContain("getGoals");
  });

  it("flushes pending tool calls without finish_reason=tool_calls (defensive)", async () => {
    const chunks = [
      makeToolChunk(0, "call-x", "listBills", '{"upcoming":true}'),
      // no finish_reason=tool_calls, just stop
      makeChatChunk(null, "stop"),
    ];
    const events = await drainChat(mockChatStream(chunks));
    const toolEvents = events.filter((e) => e.type === "tool_call");
    expect(toolEvents).toHaveLength(1);
    expect((toolEvents[0] as { name: string }).name).toBe("listBills");
  });

  it("surfaces malformed JSON arguments as empty-argument call rather than throwing", async () => {
    const chunks = [
      makeToolChunk(0, "call-bad", "doSomething", "{not valid json", "tool_calls"),
      makeChatChunk(null, "stop"),
    ];
    const events = await drainChat(mockChatStream(chunks));
    const toolEvents = events.filter((e) => e.type === "tool_call");
    expect(toolEvents).toHaveLength(1);
    expect((toolEvents[0] as { arguments: unknown }).arguments).toEqual({});
  });

  it("passes tool definitions as chat.completions tools", async () => {
    const { SubqAdapter } = await import("./subqAdapter.js");
    const adapter = new SubqAdapter("test-key");
    let capturedTools: unknown;
    const fakeClient = {
      chat: {
        completions: {
          create: vi.fn(async (params: { tools?: unknown }) => {
            capturedTools = params.tools;
            return asyncChunks([makeChatChunk(null, "stop")]);
          }),
        },
      },
    };
    (adapter as unknown as { client: unknown }).client = fakeClient;
    const toolDef = { name: "getBalance", description: "Get balance", inputSchema: { type: "object", properties: {} } };
    const gen = adapter.chat([{ role: "user", content: "hi" }], [toolDef]);
    for await (const _ of gen) {
      /* drain */
    }
    expect(Array.isArray(capturedTools)).toBe(true);
    expect((capturedTools as unknown[])[0]).toMatchObject({ type: "function", function: { name: "getBalance" } });
  });

  it("omits tools array when no tool definitions provided", async () => {
    const { SubqAdapter } = await import("./subqAdapter.js");
    const adapter = new SubqAdapter("test-key");
    let capturedTools: unknown = "SENTINEL";
    const fakeClient = {
      chat: {
        completions: {
          create: vi.fn(async (params: { tools?: unknown }) => {
            capturedTools = params.tools;
            return asyncChunks([makeChatChunk(null, "stop")]);
          }),
        },
      },
    };
    (adapter as unknown as { client: unknown }).client = fakeClient;
    const gen = adapter.chat([{ role: "user", content: "hi" }], []);
    for await (const _ of gen) {
      /* drain */
    }
    expect(capturedTools).toBeUndefined();
  });
});

// ── provider identity and baseURL ─────────────────────────────────────────────

describe("SubqAdapter identity", () => {
  it("uses SUBQ_BASE_URL as baseURL", async () => {
    const { SubqAdapter } = await import("./subqAdapter.js");
    const adapter = new SubqAdapter("sk-test");
    const internalClient = (adapter as unknown as { client: { baseURL: string } }).client;
    expect(internalClient.baseURL).toContain("subq.ai");
  });

  it("uses SUBQ_MODEL env override when set", async () => {
    const { SubqAdapter } = await import("./subqAdapter.js");
    const original = process.env.SUBQ_MODEL;
    process.env.SUBQ_MODEL = "subq-savant-latest";
    const adapter = new SubqAdapter("sk-test");
    let capturedModel: unknown;
    const fakeClient = {
      chat: {
        completions: {
          create: vi.fn(async (params: { model: unknown }) => {
            capturedModel = params.model;
            return asyncChunks([makeChatChunk(null, "stop")]);
          }),
        },
      },
    };
    (adapter as unknown as { client: unknown }).client = fakeClient;
    const gen = adapter.chat([{ role: "user", content: "hi" }], []);
    for await (const _ of gen) {
      /* drain */
    }
    expect(capturedModel).toBe("subq-savant-latest");
    process.env.SUBQ_MODEL = original;
  });

  it("falls back to subq-savant-1.4 when SUBQ_MODEL is unset", async () => {
    const { SubqAdapter } = await import("./subqAdapter.js");
    const original = process.env.SUBQ_MODEL;
    delete process.env.SUBQ_MODEL;
    const adapter = new SubqAdapter("sk-test");
    let capturedModel: unknown;
    const fakeClient = {
      chat: {
        completions: {
          create: vi.fn(async (params: { model: unknown }) => {
            capturedModel = params.model;
            return asyncChunks([makeChatChunk(null, "stop")]);
          }),
        },
      },
    };
    (adapter as unknown as { client: unknown }).client = fakeClient;
    const gen = adapter.chat([{ role: "user", content: "hi" }], []);
    for await (const _ of gen) {
      /* drain */
    }
    expect(capturedModel).toBe("subq-savant-1.4");
    if (original !== undefined) process.env.SUBQ_MODEL = original;
  });
});

// ── tool role message mapping ─────────────────────────────────────────────────

describe("SubqAdapter.chat — tool role message mapping", () => {
  it("maps tool-result messages to Chat Completions tool role with tool_call_id", async () => {
    const { SubqAdapter } = await import("./subqAdapter.js");
    const adapter = new SubqAdapter("test-key");
    let capturedMessages: unknown[] = [];
    const fakeClient = {
      chat: {
        completions: {
          create: vi.fn(async (params: { messages: unknown[] }) => {
            capturedMessages = params.messages;
            return asyncChunks([makeChatChunk(null, "stop")]);
          }),
        },
      },
    };
    (adapter as unknown as { client: unknown }).client = fakeClient;
    const gen = adapter.chat(
      [
        { role: "assistant", content: "" },
        { role: "tool", content: '{"balance":100}', toolCallId: "call-1" },
      ],
      [],
    );
    for await (const _ of gen) {
      /* drain */
    }
    const toolMsg = capturedMessages.find((m) => (m as { role: string }).role === "tool");
    expect(toolMsg).toMatchObject({ role: "tool", tool_call_id: "call-1", content: '{"balance":100}' });
  });
});
