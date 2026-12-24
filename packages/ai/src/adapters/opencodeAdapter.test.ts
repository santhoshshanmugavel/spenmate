import http from "node:http";
import type { AddressInfo } from "node:net";
import OpenAI from "openai";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OpenCodeAdapter } from "./opencodeAdapter.js";
import { MalformedProviderResponseError, ProviderInvalidRequestError, ProviderModelNotFoundError, ProviderOutageError, ProviderRateLimitError } from "../provider.js";
import type { AiEvent } from "../provider.js";

// Local OpenAI-compatible mock: records the request body, replies per `mode`.
let server: http.Server;
let baseURL: string;
let lastBody: Record<string, any> = {};
let lastHeaders: http.IncomingHttpHeaders = {};
let mode: "stream" | "429" | "401" | "402" | "400" | "404" | "418" = "stream";

const sse = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      lastBody = JSON.parse(raw || "{}");
      lastHeaders = req.headers;
      if (mode !== "stream") {
        res.writeHead(Number(mode), { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "x PROVIDER-BODY deepseek-v4.1-flash" } }));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(sse({ choices: [{ delta: { content: "Hel" } }] }));
      res.write(sse({ choices: [{ delta: { content: "lo" } }] }));
      // tool call arguments split across chunks, as real providers do
      res.write(sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "getSafeToSpend", arguments: '{"acc' } }] } }] }));
      res.write(sse({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'ount":"x"}' } }] } }] }));
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(() => server.close());

function adapter() {
  const a = new OpenCodeAdapter("test-key", "conv-1");
  (a as unknown as { client: OpenAI }).client = new OpenAI({ apiKey: "test-key", baseURL, maxRetries: 0 });
  return a;
}
async function collect(it: AsyncIterable<AiEvent>) {
  const out: AiEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

describe("OpenCodeAdapter against an OpenAI-compatible server", () => {
  it("streams text, assembles split tool-call arguments, and stops", async () => {
    mode = "stream";
    const events = await collect(adapter().chat([{ role: "user", content: "hi" }], [{ name: "getSafeToSpend", description: "d", inputSchema: { type: "object" } }], "SYS"));
    expect(events.filter((e) => e.type === "text_delta").map((e) => (e as { text: string }).text).join("")).toBe("Hello");
    expect(events.find((e) => e.type === "tool_call")).toEqual({ type: "tool_call", id: "call_1", name: "getSafeToSpend", arguments: { account: "x" } });
    expect(events.at(-1)).toEqual({ type: "message_stop" });
  });

  it("sends system first, replays tool results as user turns, and passes tools + default model", async () => {
    mode = "stream";
    await collect(
      adapter().chat(
        [
          { role: "user", content: "q" },
          { role: "assistant", content: "[called tool getSafeToSpend]" },
          { role: "tool", content: '{"x":1}', toolCallId: "call_1", toolName: "getSafeToSpend" },
        ],
        [{ name: "getSafeToSpend", description: "d", inputSchema: { type: "object" } }],
        "SYS",
      ),
    );
    expect(lastBody.model).toBe("deepseek-v4.1-flash");
    expect(lastBody.stream).toBe(true);
    expect(lastBody.messages.map((m: { role: string }) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(lastBody.messages[3].content).toContain('Result of tool getSafeToSpend');
    expect(lastBody.tools[0].function.name).toBe("getSafeToSpend");
  });

  it("maps 429 to a rate-limit error and 401/402 (our platform key) to an outage, never 'reconnect your key'", async () => {
    mode = "429";
    await expect(collect(adapter().chat([{ role: "user", content: "hi" }], []))).rejects.toBeInstanceOf(ProviderRateLimitError);
    mode = "401";
    await expect(collect(adapter().chat([{ role: "user", content: "hi" }], []))).rejects.toBeInstanceOf(ProviderOutageError);
    mode = "402";
    await expect(collect(adapter().chat([{ role: "user", content: "hi" }], []))).rejects.toBeInstanceOf(ProviderOutageError);
  });
  it("never forwards the provider's body or model name on 400/404/other errors", async () => {
    for (const [m, cls] of [["400", ProviderInvalidRequestError], ["404", ProviderModelNotFoundError], ["418", MalformedProviderResponseError]] as const) {
      mode = m;
      const err = await collect(adapter().chat([{ role: "user", content: "hi" }], [])).catch((e) => e);
      expect(err).toBeInstanceOf(cls);
      expect((err as Error).message).not.toMatch(/PROVIDER-BODY|deepseek/);
    }
  });

  it("sends the conversation id as x-opencode-session with its own user agent", async () => {
    mode = "stream";
    // Keeps the constructor's own client (and therefore its headers); only the URL is repointed.
    const a = new OpenCodeAdapter("test-key", "conv-wire");
    (a as unknown as { client: OpenAI }).client.baseURL = baseURL;
    await collect(a.chat([{ role: "user", content: "hi" }], []));
    expect(lastHeaders["x-opencode-session"]).toBe("conv-wire");
    expect(lastHeaders["user-agent"]).toBe("spencare-spensa/1.0");
  });

  it("uses a bounded timeout and a single retry on the real client", () => {
    const c = (new OpenCodeAdapter("k", "conv-1") as unknown as { client: OpenAI }).client;
    expect(c.timeout).toBe(45_000);
    expect(c.maxRetries).toBe(1);
  });
});
