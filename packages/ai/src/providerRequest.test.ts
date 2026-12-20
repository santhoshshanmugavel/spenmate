/**
 * SEC-14 Pass 2 -- adversarial tests for the guarded provider-request
 * factory. Everything runs against recording fake adapters: no network,
 * no credentials, no real provider.
 *
 * The 14 required scenarios are mapped one-to-one below:
 *   1 allowed reaches adapter                  -> "allows a benign request"
 *   2 masked only sanitized                   -> "transmits only the sanitized payload"
 *   3 blocked never reaches                   -> "never calls the adapter when blocked"
 *   4 unsupported                             -> "blocks unsupported structures"
 *   5 limit                                   -> "blocks when a limit is exceeded"
 *   6 direct invocation documented/detected   -> "documents the in-process bypass"
 *   7 retry                                   -> "re-enters the factory on every retry attempt"
 *   8 fallback                                -> "re-enters the factory for a fallback provider"
 *   9 streaming                               -> "streams adapter events through"
 *  10 streaming-after-sanitize                -> "creates the stream only after sanitization"
 *  11 provider failure leaks nothing          -> "normalizes an unknown provider failure"
 *  12 no secret in errors                     -> "boundary errors never contain the payload"
 *  13 repeated requests consistent            -> "is deterministic across repeated requests"
 *  14 mutation between prepare and execute    -> "mutation after preparation cannot change the payload"
 */

import { describe, expect, it } from "vitest";
import type { AiEvent, AiProviderAdapter, ChatMessage, ToolDefinition } from "./provider.js";
import {
  ProviderAuthenticationError,
  ProviderOutageError,
  ProviderRateLimitError,
} from "./provider.js";
import {
  executeGuardedProviderRequest,
  guardProviderRequest,
  guardProviderText,
  guardProviderValue,
  ProviderBoundaryBlockedError,
  ProviderRequestFailureError,
  PROVIDER_ATTACHMENT_MAX_ENCODED_LENGTH,
  type ProviderRequest,
} from "./providerRequest.js";

const VALID_CARD = "4111 1111 1111 1111";
const TOOL: ToolDefinition = {
  name: "getSafeToSpend",
  description: "Safe to spend",
  inputSchema: { type: "object", properties: {} },
};

/** Records every `chat()` invocation AT CALL TIME (not on first iteration). */
class RecordingAdapter implements AiProviderAdapter {
  provider = "anthropic" as const;
  readonly calls: { messages: ChatMessage[]; tools: ToolDefinition[]; system?: string }[] = [];

  private readonly events: AiEvent[];
  private readonly failures: unknown[];

  constructor(events: AiEvent[] = [{ type: "text_delta", text: "ok" }, { type: "message_stop" }], failures: unknown[] = []) {
    this.events = events;
    this.failures = [...failures];
  }

  async validateKey(): Promise<{ valid: boolean; error?: string }> {
    return { valid: true };
  }

  chat(messages: ChatMessage[], tools: ToolDefinition[], system?: string): AsyncIterable<AiEvent> {
    this.calls.push({ messages, tools, system });
    const failure = this.failures.shift();
    const events = this.events;
    return (async function* (): AsyncGenerator<AiEvent> {
      if (failure !== undefined) throw failure;
      for (const event of events) yield event;
    })();
  }
}

async function collect(events: AsyncIterable<AiEvent>): Promise<AiEvent[]> {
  const collected: AiEvent[] = [];
  for await (const event of events) collected.push(event);
  return collected;
}

function requestWith(content: string): ProviderRequest {
  // A fresh tool per request: tests mutate their own request after preparation.
  return {
    messages: [{ role: "user", content }],
    tools: [{ ...TOOL, inputSchema: { type: "object", properties: {} } }],
    system: "You are Spensa.",
  };
}

describe("executeGuardedProviderRequest", () => {
  // 1
  it("allows a benign request and hands it to the adapter", async () => {
    const adapter = new RecordingAdapter();
    const request = requestWith("How much can I spend?");

    const events = await collect(
      executeGuardedProviderRequest({ adapter, request, operation: "spensa_chat" }),
    );

    expect(events).toEqual([{ type: "text_delta", text: "ok" }, { type: "message_stop" }]);
    expect(adapter.calls).toHaveLength(1);
    expect(adapter.calls[0]!.messages).toEqual([{ role: "user", content: "How much can I spend?" }]);
    expect(adapter.calls[0]!.system).toBe("You are Spensa.");
    expect(adapter.calls[0]!.tools).toEqual([TOOL]);
  });

  // 2
  it("transmits only the sanitized payload when the classifier masks", async () => {
    const adapter = new RecordingAdapter();
    const request = requestWith(`My card is ${VALID_CARD} and I spent ₹500 on lunch.`);

    await collect(executeGuardedProviderRequest({ adapter, request, operation: "spensa_chat" }));

    const sent = JSON.stringify(adapter.calls[0]!.messages);
    expect(sent).toContain("[MASKED_PII]");
    expect(sent).toContain("[MASKED_AMOUNT]");
    expect(sent).not.toContain("4111");
    expect(sent).not.toContain("500");
    // The caller's own object was never mutated.
    expect(request.messages[0]!.content).toContain(VALID_CARD);
  });

  // 3
  it("never calls the adapter when the boundary blocks", async () => {
    const adapter = new RecordingAdapter();
    const request: ProviderRequest = {
      messages: [{ role: "user", content: (() => "not data") as never }],
    };

    expect(() => executeGuardedProviderRequest({ adapter, request, operation: "spensa_chat" })).toThrow(
      ProviderBoundaryBlockedError,
    );
    expect(adapter.calls).toHaveLength(0);
  });

  // 4
  it("blocks unsupported structures with a stable code", () => {
    const adapter = new RecordingAdapter();
    const request: ProviderRequest = {
      messages: [{ role: "user", content: Symbol("unsupported") as never }],
    };

    try {
      executeGuardedProviderRequest({ adapter, request, operation: "spensa_chat" });
      expect.unreachable("expected a boundary block");
    } catch (err) {
      expect(err).toBeInstanceOf(ProviderBoundaryBlockedError);
      expect((err as ProviderBoundaryBlockedError).code).toBe("unsupported_structure");
      expect((err as ProviderBoundaryBlockedError).operation).toBe("spensa_chat");
    }
    expect(adapter.calls).toHaveLength(0);
  });

  // 5
  it("blocks when a limit is exceeded", () => {
    const adapter = new RecordingAdapter();
    const request = requestWith("x".repeat(100));

    try {
      executeGuardedProviderRequest({ adapter, request, policy: { maxStringLength: 10 }, operation: "spensa_chat" });
      expect.unreachable("expected a boundary block");
    } catch (err) {
      expect(err).toBeInstanceOf(ProviderBoundaryBlockedError);
      expect((err as ProviderBoundaryBlockedError).code).toBe("limit_exceeded");
    }
    expect(adapter.calls).toHaveLength(0);
  });

  // 6
  it("documents the in-process bypass: raw adapters can still be imported and called directly", async () => {
    const { FakeAiProviderAdapter } = await import("./adapters/fakeAdapter.js");
    const raw = new FakeAiProviderAdapter([{ kind: "text", text: "raw" }]);

    for await (const _event of raw.chat([{ role: "user", content: `card ${VALID_CARD}` }], [], "system")) {
      // drain
    }

    // The bypass is real and therefore documented, not claimed away.
    expect(raw.receivedCalls[0]!.messages[0]!.content).toContain(VALID_CARD);

    // The package index exposes no concrete adapter, adapter factory or
    // document-extraction helper -- the guarded factory is the only path.
    const packageIndex = await import("./index.js");
    expect("AnthropicAdapter" in packageIndex).toBe(false);
    expect("FakeAiProviderAdapter" in packageIndex).toBe(false);
    expect("buildAdapterForProvider" in packageIndex).toBe(false);
    expect("resolveProviderAdapter" in packageIndex).toBe(false);
    expect("extractDocumentText" in packageIndex).toBe(false);
  });

  // 7
  it("re-enters the factory on every retry attempt instead of reusing the original", async () => {
    const adapter = new RecordingAdapter(undefined, [new ProviderRateLimitError()]);
    const request = requestWith("first question");

    let attempts = 0;
    for (;;) {
      attempts += 1;
      try {
        await collect(executeGuardedProviderRequest({ adapter, request, operation: "spensa_chat" }));
        break;
      } catch (err) {
        if (err instanceof ProviderRateLimitError && attempts === 1) {
          // The retry sees a newer request; it must be re-sanitized, not reused.
          request.messages[0]!.content = "second question ₹700";
          continue;
        }
        throw err;
      }
    }

    expect(attempts).toBe(2);
    expect(adapter.calls).toHaveLength(2);
    expect(adapter.calls[0]!.messages[0]!.content).toBe("first question");
    expect(adapter.calls[1]!.messages[0]!.content).toContain("second question");
    expect(adapter.calls[1]!.messages[0]!.content).toContain("[MASKED_AMOUNT]");
    expect(adapter.calls[1]!.messages[0]!.content).not.toContain("₹700");
  });

  // 8
  it("re-enters the factory for a fallback provider rather than reusing the primary payload", async () => {
    const primary = new RecordingAdapter([], [new ProviderOutageError()]);
    const secondary = new RecordingAdapter();
    const request = requestWith("card 4111 1111 1111 1111");

    await expect(
      collect(executeGuardedProviderRequest({ adapter: primary, request, operation: "spensa_chat" })),
    ).rejects.toBeInstanceOf(ProviderOutageError);

    request.messages[0]!.content = "fallback question ₹900";
    await collect(executeGuardedProviderRequest({ adapter: secondary, request, operation: "spensa_chat" }));

    expect(primary.calls).toHaveLength(1);
    expect(secondary.calls).toHaveLength(1);
    expect(JSON.stringify(primary.calls[0]!.messages)).not.toContain("4111");
    expect(secondary.calls[0]!.messages[0]!.content).toContain("fallback question");
    expect(secondary.calls[0]!.messages[0]!.content).toContain("[MASKED_AMOUNT]");
  });

  it("classifies structured tool results: no raw amount, balance or card number survives", async () => {
    const adapter = new RecordingAdapter();
    const content = JSON.stringify({
      amountMinor: 12500,
      balanceMinor: 999000,
      cardNumber: VALID_CARD,
    });

    await collect(
      executeGuardedProviderRequest({
        adapter,
        request: { messages: [{ role: "tool", content, toolCallId: "call-1", toolName: "searchTransactions" }] },
        operation: "spensa_chat",
      }),
    );

    const sent = adapter.calls[0]!.messages[0]!;
    // Structure and correlation fields are preserved.
    expect(sent.role).toBe("tool");
    expect(sent.toolCallId).toBe("call-1");
    expect(sent.toolName).toBe("searchTransactions");
    // No raw amount, balance or card number survives -- the JSON is parsed and
    // classified as an object, not merely pattern-matched as text.
    expect(sent.content).not.toContain("12500");
    expect(sent.content).not.toContain("999000");
    expect(sent.content).not.toContain("4111");
    expect(JSON.parse(sent.content)).toEqual({
      amountMinor: "[MASKED_VALUE]",
      balanceMinor: "[MASKED_VALUE]",
      cardNumber: "[MASKED_VALUE]",
    });
  });

  // 9
  it("streams adapter events through unchanged", async () => {
    const adapter = new RecordingAdapter([
      { type: "text_delta", text: "Hello " },
      { type: "text_delta", text: "there" },
      { type: "message_stop" },
    ]);

    const events = await collect(
      executeGuardedProviderRequest({ adapter, request: requestWith("hi"), operation: "spensa_chat" }),
    );

    expect(events).toEqual([
      { type: "text_delta", text: "Hello " },
      { type: "text_delta", text: "there" },
      { type: "message_stop" },
    ]);
  });

  // 10
  it("creates the stream only after sanitization", async () => {
    const order: string[] = [];
    const adapter: AiProviderAdapter = {
      provider: "anthropic",
      validateKey: async () => ({ valid: true }),
      chat(messages) {
        order.push("adapter");
        // What the adapter sees at creation time is already sanitized.
        order.push(messages[0]!.content);
        return (async function* (): AsyncGenerator<AiEvent> {
          yield { type: "message_stop" };
        })();
      },
    };

    await collect(
      executeGuardedProviderRequest({
        adapter,
        request: requestWith(`card ${VALID_CARD}`),
        operation: "spensa_chat",
      }),
    );

    expect(order).toEqual(["adapter", "card [MASKED_PII]"]);
  });

  // 11
  it("normalizes an unknown provider failure without leaking its message", async () => {
    const secret = "sk-live-SUPER-SECRET";
    const adapter = new RecordingAdapter([], [new Error(`boom ${secret} ₹500 ${VALID_CARD}`)]);

    try {
      await collect(
        executeGuardedProviderRequest({ adapter, request: requestWith("hi"), operation: "spensa_chat" }),
      );
      expect.unreachable("expected a provider failure");
    } catch (err) {
      expect(err).toBeInstanceOf(ProviderRequestFailureError);
      const serialized = `${(err as Error).message} ${(err as Error).name} ${(err as Error).stack ?? ""}`;
      expect(serialized).not.toContain(secret);
      expect(serialized).not.toContain("4111");
      expect(serialized).not.toContain("500");
    }
  });

  it("preserves the existing provider taxonomy (retry/status behavior depends on it)", async () => {
    const original = new ProviderAuthenticationError();
    const adapter = new RecordingAdapter([], [original]);

    await expect(
      collect(executeGuardedProviderRequest({ adapter, request: requestWith("hi"), operation: "spensa_chat" })),
    ).rejects.toBe(original);
  });

  // 12
  it("boundary errors never contain the payload", () => {
    const secret = "sk-live-SUPER-SECRET";
    const request: ProviderRequest = {
      messages: [{ role: "user", content: `key ${secret} card ${VALID_CARD}` }],
    };

    try {
      executeGuardedProviderRequest({
        adapter: new RecordingAdapter(),
        request,
        policy: { maxStringLength: 5 },
        operation: "spensa_chat",
      });
      expect.unreachable("expected a boundary block");
    } catch (err) {
      expect(err).toBeInstanceOf(ProviderBoundaryBlockedError);
      const boundary = err as ProviderBoundaryBlockedError;
      const serialized = [boundary.message, boundary.code, boundary.operation, boundary.findingCodes.join(","), boundary.stack ?? ""].join(" ");
      expect(serialized).not.toContain(secret);
      expect(serialized).not.toContain("4111");
      expect(serialized).not.toContain("card");
    }
  });

  // 13
  it("is deterministic across repeated requests sharing one policy object", async () => {
    const policy = { maxStringLength: 10_000, preferredCurrency: "INR" as const };
    const request = requestWith(`mail me at user@example.com, spent ₹1,250`);
    const first = new RecordingAdapter();
    const second = new RecordingAdapter();

    await collect(executeGuardedProviderRequest({ adapter: first, request, policy, operation: "spensa_chat" }));
    await collect(executeGuardedProviderRequest({ adapter: second, request, policy, operation: "spensa_chat" }));

    expect(second.calls[0]!.messages).toEqual(first.calls[0]!.messages);
    expect(second.calls[0]!.messages[0]!.content).not.toContain("user@example.com");
  });

  // 14
  it("mutation after preparation cannot change what is transmitted", async () => {
    const adapter = new RecordingAdapter();
    const request = requestWith("original question");
    const stream = executeGuardedProviderRequest({ adapter, request, operation: "spensa_chat" });

    // Mutate the caller's request AFTER the factory prepared the payload --
    // messages AND tools.
    request.messages[0]!.content = `mutated card ${VALID_CARD}`;
    request.messages.push({ role: "user", content: "mutated extra" });
    request.tools![0]!.description = "mutated description";
    request.tools![0]!.inputSchema = { type: "object", properties: { mutated: { type: "string" } } };

    await collect(stream);

    expect(adapter.calls[0]!.messages).toEqual([{ role: "user", content: "original question" }]);
    // Tools are copied and deep-frozen: caller mutation cannot reach the adapter.
    expect(adapter.calls[0]!.tools[0]!.description).toBe("Safe to spend");
    expect(adapter.calls[0]!.tools[0]!.inputSchema).toEqual({ type: "object", properties: {} });
    expect(Object.isFrozen(adapter.calls[0]!.tools)).toBe(true);
    expect(Object.isFrozen(adapter.calls[0]!.tools[0])).toBe(true);
    expect(Object.isFrozen(adapter.calls[0]!.tools[0]!.inputSchema)).toBe(true);
    // No aliasing: the adapter never received the caller's object graph.
    expect(adapter.calls[0]!.messages).not.toBe(request.messages);
    expect(adapter.calls[0]!.messages[0]).not.toBe(request.messages[0]);
    expect(adapter.calls[0]!.tools).not.toBe(request.tools);
    expect(adapter.calls[0]!.tools[0]).not.toBe(request.tools![0]);
  });
});

describe("truncation boundaries -- classify first, truncate second", () => {
  it.each(["₹1,23,456", "user@example.com", "+91 98765 43210", "4111 1111 1111 1111"])(
    "no raw fragment of %s survives any cut of the sanitized text",
    (token) => {
      const text = `prefix ${token} suffix`;
      for (let cut = 0; cut <= text.length; cut += 1) {
        const safe = guardProviderText(text, undefined, "test", cut);
        expect(safe.length).toBeLessThanOrEqual(cut);
        expect(safe).not.toContain(token);
        expect(safe).not.toMatch(/\d{4,}/);
        expect(safe).not.toContain("@");
      }
    },
  );

  it("never leaves a raw JSON fragment at any cut of a classified structured payload", () => {
    const serialized = JSON.stringify(
      guardProviderValue(
        { amountMinor: 12500, cardNumber: "4111 1111 1111 1111", nested: { balanceMinor: 999000 } },
        undefined,
        "test",
      ),
    );
    for (let cut = 0; cut <= serialized.length; cut += 1) {
      const sliced = serialized.slice(0, cut);
      expect(sliced).not.toContain("12500");
      expect(sliced).not.toContain("4111");
      expect(sliced).not.toContain("999000");
    }
  });

  it("disposition: a cut inside a fixed mask token is ACCEPTED -- no digits, no original data, not reconstructable", () => {
    const text = "card 4111 1111 1111 1111";
    const full = guardProviderText(text);
    for (let cut = 0; cut <= text.length; cut += 1) {
      const safe = guardProviderText(text, undefined, "test", cut);
      // Always a prefix of the fully-sanitized text (never recombined raw data).
      expect(full.startsWith(safe)).toBe(true);
      expect(safe).not.toMatch(/[0-9@]/);
    }
  });

  it("never splits a multibyte character at a truncation boundary", () => {
    const text = `${"😀".repeat(50)} ₹1,234`;
    for (let cut = 0; cut <= text.length; cut += 1) {
      const safe = guardProviderText(text, undefined, "test", cut);
      expect(safe).not.toContain("1,234");
      for (let index = 0; index < safe.length; index += 1) {
        const code = safe.charCodeAt(index);
        if (code >= 0xd800 && code <= 0xdbff) {
          const next = safe.charCodeAt(index + 1);
          expect(next >= 0xdc00 && next <= 0xdfff).toBe(true);
          index += 1;
        } else {
          expect(code >= 0xdc00 && code <= 0xdfff).toBe(false);
        }
      }
    }
  });
});

describe("guardProviderRequest -- parse-before-limit for structured tool results", () => {
  function toolRequest(content: string): ProviderRequest {
    return { messages: [{ role: "tool", content, toolCallId: "call-1", toolName: "searchTransactions" }] };
  }

  function blockFor(content: string, policy: Parameters<typeof guardProviderRequest>[1]): ProviderBoundaryBlockedError {
    try {
      guardProviderRequest(toolRequest(content), policy, "spensa_chat");
    } catch (err) {
      expect(err).toBeInstanceOf(ProviderBoundaryBlockedError);
      return err as ProviderBoundaryBlockedError;
    }
    expect.unreachable("expected a boundary block");
  }

  it("parses and classifies a tool result exactly at the limit", () => {
    const content = JSON.stringify({ cardNumber: VALID_CARD });
    const safe = guardProviderRequest(toolRequest(content), { maxStringLength: content.length }, "spensa_chat");
    expect(safe.messages[0]!.content).toContain("[MASKED_VALUE]");
    expect(safe.messages[0]!.content).not.toContain("4111");
  });

  it("does not parse (and blocks) a tool result one character over the limit", () => {
    const content = JSON.stringify({ note: "OVERSIZED-SENTINEL" });
    const error = blockFor(content, { maxStringLength: content.length - 1 });
    expect(error.code).toBe("limit_exceeded");
    expect(error.message).not.toContain("OVERSIZED-SENTINEL");
    expect(error.findingCodes.join(",")).not.toContain("OVERSIZED-SENTINEL");
  });

  it("blocks deep JSON after a bounded parse", () => {
    let deep: Record<string, unknown> = { leaf: "DEEP-SENTINEL" };
    for (let index = 0; index < 10; index += 1) deep = { nested: deep };
    const error = blockFor(JSON.stringify(deep), { maxDepth: 3 });
    expect(error.code).toBe("limit_exceeded");
    expect(error.message).not.toContain("DEEP-SENTINEL");
  });

  it("blocks an oversized JSON array after a bounded parse", () => {
    const error = blockFor(JSON.stringify([1, 2, 3, 4]), { maxArrayLength: 2 });
    expect(error.code).toBe("limit_exceeded");
  });

  it("keeps malformed JSON as text and still masks it", () => {
    const malformed = `{"amountMinor": 12500, "card": ${VALID_CARD}`;
    const safe = guardProviderRequest(toolRequest(malformed), undefined, "spensa_chat");
    expect(safe.messages[0]!.content).toContain("[MASKED_PII]");
    expect(safe.messages[0]!.content).not.toContain("4111");
  });
});

describe("guardProviderRequest attachments", () => {
  it("forwards opaque document bytes while classifying only their metadata", () => {
    const data = "A".repeat(300_000); // would exceed maxStringLength if it were text
    const safe = guardProviderRequest(
      { messages: [], attachments: [{ mimeType: "application/pdf", data }] },
      undefined,
      "receipt_extraction",
    );

    expect(safe.attachments).toEqual([{ mimeType: "application/pdf", data }]);
  });

  it("bounds opaque attachment bytes explicitly (the text policy cannot)", () => {
    expect(() =>
      guardProviderRequest(
        {
          messages: [],
          attachments: [
            { mimeType: "application/pdf", data: "A".repeat(PROVIDER_ATTACHMENT_MAX_ENCODED_LENGTH + 1) },
          ],
        },
        undefined,
        "receipt_extraction",
      ),
    ).toThrow(ProviderBoundaryBlockedError);
  });

  it("masks sensitive metadata and never returns the bytes alongside a block", () => {
    const data = "cGRm";
    const masked = guardProviderRequest(
      { messages: [], attachments: [{ mimeType: "image/png user@example.com", data }] },
      undefined,
      "receipt_extraction",
    );
    expect(masked.attachments[0]!.mimeType).toContain("[MASKED_PII]");
    expect(masked.attachments[0]!.data).toBe(data);

    expect(() =>
      guardProviderRequest(
        { messages: [], attachments: [{ mimeType: undefined as never, data: `secret ${VALID_CARD}` }] },
        undefined,
        "receipt_extraction",
      ),
    ).toThrow(ProviderBoundaryBlockedError);
  });
});
