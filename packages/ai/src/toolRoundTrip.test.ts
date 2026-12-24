import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { Money } from "@spencare/domain-core";
import type { AiProviderAdapter } from "./provider.js";

/**
 * Tool-call round-trip contract tests (Prompt 9). The REAL orchestrator is
 * driven with each REAL adapter over a mocked SDK client. The mock client
 * enforces the provider's documented pairing rule on every request and
 * records a violation instead of silently accepting a malformed one:
 *   - OpenAI Responses: a `function_call_output` needs a `function_call`
 *     with the same call_id earlier in `input`.
 *   - Gemini: a `functionResponse` content must directly follow a model
 *     content holding the matching `functionCall`.
 *   - Anthropic: a `tool_result` block needs a prior assistant `tool_use`
 *     with the same id; messages must start with a user turn.
 *   - OpenCode (Chat Completions): a `tool` message needs a prior assistant
 *     message whose `tool_calls` holds the id.
 * Deterministic: no network, no credentials.
 */

vi.mock("@spencare/domain-application", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@spencare/domain-application")>();
  return {
    getProfile: vi.fn(),
    getSafeToSpend: vi.fn(),
    getNetWorth: vi.fn(),
    getDashboardSummary: vi.fn(),
    listAccounts: vi.fn(),
    listTransactions: vi.fn(),
    listTransactionItemSummaries: vi.fn().mockResolvedValue([]),
    listBudgetsWithUsage: vi.fn(),
    listCategories: vi.fn(),
    listGoals: vi.fn(),
    calculateProgress: vi.fn(),
    getUpcomingBills: vi.fn(),
    getCashFlowOverview: vi.fn(),
    listBillPredictions: vi.fn(),
    listPlansWithSummaries: vi.fn(),
    getPlanDetail: vi.fn(),
    listCommitments: vi.fn(),
    // Real (Phase 18 relocation, was previously packages/ai's own local
    // implementation) -- these call into the already-mocked
    // @spencare/domain-infra functions below (proposeConfirmation,
    // callConfirmCommand, etc.), so keeping them real here preserves
    // every existing assertion about propose/confirm behavior unchanged.
    proposeCommand: actual.proposeCommand,
    confirmCommand: actual.confirmCommand,
    cancelPendingCommand: actual.cancelPendingCommand,
    getProposal: actual.getProposal,
    describeAmountForProvider: actual.describeAmountForProvider,
    toAiAccountSummaryInput: actual.toAiAccountSummaryInput,
    toAiAccountSummariesForContext: actual.toAiAccountSummariesForContext,
  };
});

vi.mock("@spencare/domain-infra", () => ({
  createConversation: vi.fn(),
  getConversation: vi.fn(),
  insertMessage: vi.fn(),
  listMessages: vi.fn(),
  touchConversation: vi.fn(),
  proposeConfirmation: vi.fn(),
  callConfirmCommand: vi.fn(),
  cancelConfirmation: vi.fn(),
  getPendingConfirmation: vi.fn(),
  getActiveEncryptedCredential: vi.fn(),
  checkAndIncrementRateLimit: vi.fn(),
  decryptSecret: vi.fn(),
  getCategorySpending: vi.fn(),
}));

const ctx = { userId: "u1", email: "a@b.com", supabase: {} as never, serviceRoleSupabase: {} as never };

async function setupBaseMocks() {
  const app = await import("@spencare/domain-application");
  const infra = await import("@spencare/domain-infra");

  vi.mocked(app.getProfile).mockResolvedValue({ privacy_mode_enabled: false, preferred_currency: "INR" } as never);
  vi.mocked(app.getSafeToSpend).mockResolvedValue({
    state: "balance_only",
    amount: Money.fromMinorUnits(500000n, "INR"),
    availableBalance: Money.fromMinorUnits(500000n, "INR"),
    goalReservedTotal: Money.zero("INR"),
    cardPaymentReservedTotal: Money.zero("INR"),
    upcomingBillsTotal: Money.zero("INR"),
    commitmentReservedTotal: Money.zero("INR"),
    ownedSpendableTotal: Money.fromMinorUnits(500000n, "INR"),
    creditAvailableTotal: Money.zero("INR"),
  } as never);
  vi.mocked(app.getNetWorth).mockResolvedValue({
    netWorth: Money.fromMinorUnits(500000n, "INR"),
    totalAssets: Money.fromMinorUnits(500000n, "INR"),
    totalLiabilities: Money.zero("INR"),
  } as never);
  vi.mocked(app.listAccounts).mockResolvedValue([
    { id: "a1", user_id: "u1", type: "bank", name: "HDFC Bank", currency: "INR", balance_minor: 1000000, credit_limit_minor: null, credit_used_minor: null, market_value_minor: null, is_archived: false, created_at: "", updated_at: "" },
  ] as never);
  vi.mocked(app.listBudgetsWithUsage).mockResolvedValue([] as never);
  vi.mocked(app.listCategories).mockResolvedValue([{ id: "c1", user_id: null, name: "Dining", icon: null, is_system: true }] as never);
  vi.mocked(app.listGoals).mockResolvedValue([] as never);
  vi.mocked(app.getUpcomingBills).mockResolvedValue([] as never);
  vi.mocked(app.getCashFlowOverview).mockResolvedValue({ incomeMinor: 0, expenseMinor: 0, netMinor: 0 } as never);
  vi.mocked(app.listTransactions).mockResolvedValue([] as never);
  vi.mocked(app.listBillPredictions).mockResolvedValue([] as never);
  vi.mocked(app.listCommitments).mockResolvedValue([] as never);

  vi.mocked(infra.getConversation).mockResolvedValue({ id: "289f5e56-21a8-4ee0-865f-c02c11f4d874", user_id: "u1", title: null, created_at: "", updated_at: "", archived_at: null } as never);
  vi.mocked(infra.createConversation).mockResolvedValue({ id: "289f5e56-21a8-4ee0-865f-c02c11f4d874", user_id: "u1", title: null, created_at: "", updated_at: "", archived_at: null } as never);
  vi.mocked(infra.listMessages).mockResolvedValue([] as never);
  vi.mocked(infra.insertMessage).mockImplementation(async (_client, conversationId, role, content) => ({ id: `msg-${Math.random()}`, conversation_id: conversationId, role, content, created_at: "" }) as never);
  vi.mocked(infra.touchConversation).mockResolvedValue(undefined as never);

  return { app, infra };
}

beforeEach(() => {
  vi.clearAllMocks();
});

const CID = "289f5e56-21a8-4ee0-865f-c02c11f4d874";

type Call = { id: string; name: string; args: Record<string, unknown> };
type Step = ({ kind: "tool"; more?: Call[] } & Call) | { kind: "text"; text: string };
const callsOf = (s: Extract<Step, { kind: "tool" }>): Call[] => [{ id: s.id, name: s.name, args: s.args }, ...(s.more ?? [])];
type Harness = { make: () => Promise<AiProviderAdapter>; requests: unknown[]; violations: string[] };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

async function* iter<T = Any>(items: T[]): AsyncGenerator<T> {
  for (const i of items) yield i;
}

function openAiHarness(steps: Step[]): Harness {
  const requests: unknown[] = [];
  const violations: string[] = [];
  let n = 0;
  const stream = (params: { input: Any[] }) => {
    requests.push(params.input);
    const calls = new Set<string>();
    for (const item of params.input) {
      if (item.type === "function_call") calls.add(item.call_id);
      if (item.type === "function_call_output" && !calls.has(item.call_id)) violations.push(`openai: function_call_output ${item.call_id} has no preceding function_call`);
    }
    const s = steps[n++]!;
    return iter<Any>(s.kind === "tool" ? callsOf(s).map((c) => ({ type: "response.output_item.done", item: { type: "function_call", call_id: c.id, name: c.name, arguments: JSON.stringify(c.args) } })) : [{ type: "response.output_text.delta", delta: s.text }]);
  };
  return {
    requests,
    violations,
    make: async () => {
      const { OpenAiAdapter } = await import("./adapters/openaiAdapter.js");
      const a = new OpenAiAdapter("k");
      (a as Any).client = { responses: { stream } };
      return a;
    },
  };
}

function geminiHarness(steps: Step[]): Harness {
  const requests: unknown[] = [];
  const violations: string[] = [];
  let n = 0;
  const generateContentStream = async (opts: { contents: Any[] }) => {
    requests.push(opts.contents);
    opts.contents.forEach((c, i) => {
      const fr = c.parts?.find((p: Any) => p.functionResponse)?.functionResponse;
      if (!fr) return;
      const prev = opts.contents[i - 1];
      const fc = prev?.role === "model" ? prev.parts?.find((p: Any) => p.functionCall)?.functionCall : undefined;
      if (!fc || fc.name !== fr.name) violations.push(`gemini: functionResponse ${fr.name} does not directly follow a model functionCall`);
    });
    const s = steps[n++]!;
    return iter(s.kind === "tool" ? [{ text: undefined, candidates: [{ content: { parts: callsOf(s).map((c) => ({ functionCall: { id: c.id, name: c.name, args: c.args } })) } }] }] : [{ text: s.text, candidates: [] }]);
  };
  return {
    requests,
    violations,
    make: async () => {
      const { GeminiAdapter } = await import("./adapters/geminiAdapter.js");
      const a = new GeminiAdapter("k");
      (a as Any).client = { models: { generateContentStream } };
      return a;
    },
  };
}

function anthropicHarness(steps: Step[]): Harness {
  const requests: unknown[] = [];
  const violations: string[] = [];
  let n = 0;
  const stream = (params: { messages: Any[] }) => {
    requests.push(params.messages);
    if (params.messages[0]?.role !== "user") violations.push("anthropic: first message is not a user turn");
    const uses = new Set<string>();
    for (const m of params.messages) {
      if (!Array.isArray(m.content)) continue;
      for (const b of m.content) {
        if (b.type === "tool_use") uses.add(b.id);
        if (b.type === "tool_result" && !uses.has(b.tool_use_id)) violations.push(`anthropic: tool_result ${b.tool_use_id} has no preceding tool_use`);
      }
    }
    const s = steps[n++]!;
    const events = s.kind === "text" ? [{ type: "content_block_delta", delta: { type: "text_delta", text: s.text } }] : [];
    const final = { content: s.kind === "tool" ? callsOf(s).map((c) => ({ type: "tool_use", id: c.id, name: c.name, input: c.args })) : [] };
    return Object.assign(iter(events), { finalMessage: async () => final });
  };
  return {
    requests,
    violations,
    make: async () => {
      const { AnthropicAdapter } = await import("./adapters/anthropicAdapter.js");
      const a = new AnthropicAdapter("k");
      (a as Any).client = { messages: { stream } };
      return a;
    },
  };
}

function openCodeHarness(steps: Step[]): Harness {
  const requests: unknown[] = [];
  const violations: string[] = [];
  let n = 0;
  const create = async (params: { messages: Any[] }) => {
    requests.push(params.messages);
    const ids = new Set<string>();
    for (const m of params.messages) {
      for (const c of m.tool_calls ?? []) ids.add(c.id);
      if (m.role === "tool" && !ids.has(m.tool_call_id)) violations.push(`opencode: tool message ${m.tool_call_id} has no preceding tool_calls`);
    }
    const s = steps[n++]!;
    return iter(s.kind === "tool" ? [{ choices: [{ delta: { tool_calls: callsOf(s).map((c, index) => ({ index, id: c.id, function: { name: c.name, arguments: JSON.stringify(c.args) } })) } }] }] : [{ choices: [{ delta: { content: s.text } }] }]);
  };
  return {
    requests,
    violations,
    make: async () => {
      const { OpenCodeAdapter } = await import("./adapters/opencodeAdapter.js");
      const a = new OpenCodeAdapter("k", CID);
      (a as Any).client = { chat: { completions: { create } } };
      return a;
    },
  };
}

const PROVIDERS: [string, (steps: Step[]) => Harness][] = [
  ["OpenAI", openAiHarness],
  ["Gemini", geminiHarness],
  ["Anthropic", anthropicHarness],
  ["OpenCode (platform default)", openCodeHarness],
];

async function drive(adapter: AiProviderAdapter, history: Any[] = []) {
  const { infra } = await setupBaseMocks();
  if (history.length) vi.mocked(infra.listMessages).mockResolvedValue(history as never);
  const { sendMessage } = await import("./orchestrator.js");
  const events: Any[] = [];
  for await (const e of sendMessage(ctx, { conversationId: CID, content: "How much can I spend and what is my net worth?" }, { adapterOverride: adapter })) events.push(e);
  return { events, infra };
}

const row = (role: string, content: Any) => ({ id: `h-${Math.random()}`, conversation_id: CID, role, content, created_at: "" });

describe.each(PROVIDERS)("tool-call round trip — %s", (_name, makeHarness) => {
  it("two sequential tool calls then an answer: every request satisfies the provider's tool pairing contract", async () => {
    const h = makeHarness([
      { kind: "tool", id: "call-1", name: "getSafeToSpend", args: {} },
      { kind: "tool", id: "call-2", name: "getAccounts", args: {} },
      { kind: "text", text: "You can spend Rs 5,000." },
    ]);
    const { events, infra } = await drive(await h.make());

    expect(h.violations).toEqual([]);
    expect(events.find((e) => e.type === "error")).toBeUndefined();
    expect(events.filter((e) => e.type === "tool_call_started").map((e) => e.toolName)).toEqual(["getSafeToSpend", "getAccounts"]);
    expect(events.filter((e) => e.type === "text_delta").map((e) => e.text).join("")).toBe("You can spend Rs 5,000.");
    expect(h.requests).toHaveLength(3);
    // each real tool result is ADDED to the next request: the context message already
    // carries 500000, so assert the occurrence count grows, not mere presence
    const count = (r: unknown, needle: string) => (JSON.stringify(r).split(needle).length - 1);
    expect(count(h.requests[1], "500000")).toBeGreaterThan(count(h.requests[0], "500000")); // getSafeToSpend result
    expect(count(h.requests[2], "HDFC Bank")).toBeGreaterThan(count(h.requests[1], "HDFC Bank")); // getAccounts result
    expect(events.filter((e) => e.type === "tool_call_result").map((e) => e.isError)).toEqual([false, false]); // real registered tools, not "Unknown tool"

    // ids stay associated: each persisted tool_result carries its call's id, in order
    const rows = vi.mocked(infra.insertMessage).mock.calls.map((c) => c[3] as Any);
    expect(rows.filter((c) => c.kind === "tool_call").map((c) => [c.toolCallId, c.toolName])).toEqual([["call-1", "getSafeToSpend"], ["call-2", "getAccounts"]]);
    expect(rows.filter((c) => c.kind === "tool_result").map((c) => [c.toolCallId, c.toolName])).toEqual([["call-1", "getSafeToSpend"], ["call-2", "getAccounts"]]);
  });

  it("a later turn that replays stored tool_call + tool_result history is accepted by the provider", async () => {
    const h = makeHarness([{ kind: "text", text: "Same as before." }]);
    const { events } = await drive(await h.make(), [
      row("user", { kind: "text", text: "what can I spend?" }),
      row("assistant", { kind: "tool_call", toolName: "getSafeToSpend", arguments: {}, toolCallId: "old-1" }),
      row("tool", { kind: "tool_result", toolCallId: "old-1", toolName: "getSafeToSpend", result: { amountMinor: 424242 }, isError: false }),
      row("assistant", { kind: "text", text: "Rs 5,000." }),
      row("user", { kind: "text", text: "How much can I spend and what is my net worth?" }),
    ]);
    expect(h.violations).toEqual([]);
    expect(events.find((e) => e.type === "error")).toBeUndefined();
    expect(events.filter((e) => e.type === "text_delta").map((e) => e.text).join("")).toBe("Same as before.");
    expect(JSON.stringify(h.requests[0])).toContain("424242"); // the replayed stored tool result, not context data
  });

  it("several tool calls emitted in ONE provider turn are each executed, persisted with their own id, and answered", async () => {
    const h = makeHarness([
      { kind: "tool", id: "call-1", name: "getSafeToSpend", args: {}, more: [{ id: "call-2", name: "getAccounts", args: {} }] },
      { kind: "text", text: "Done." },
    ]);
    const { events, infra } = await drive(await h.make());
    expect(h.violations).toEqual([]);
    expect(events.find((e) => e.type === "error")).toBeUndefined();
    expect(events.filter((e) => e.type === "tool_call_started").map((e) => e.toolName)).toEqual(["getSafeToSpend", "getAccounts"]);
    const rows = vi.mocked(infra.insertMessage).mock.calls.map((c) => c[3] as Any);
    expect(rows.filter((c) => c.kind === "tool_result").map((c) => c.toolCallId)).toEqual(["call-1", "call-2"]);
    expect(events.filter((e) => e.type === "tool_call_result").map((e) => e.isError)).toEqual([false, false]);
    // BOTH results of the same provider turn reach the next request (counts grow; context alone already holds both strings)
    const n = (r: unknown, needle: string) => JSON.stringify(r).split(needle).length - 1;
    expect(n(h.requests[1], "500000")).toBeGreaterThan(n(h.requests[0], "500000"));
    expect(n(h.requests[1], "HDFC Bank")).toBeGreaterThan(n(h.requests[0], "HDFC Bank"));
    expect(events.filter((e) => e.type === "text_delta").map((e) => e.text).join("")).toBe("Done.");
  });

  it("a long history sliced mid-exchange still starts with a user turn for the provider", async () => {
    const h = makeHarness([{ kind: "text", text: "ok" }]);
    // 20 user/assistant pairs + the latest user message = 41 rows: the 40-row window drops the
    // first user turn and so would START on an assistant turn without the leading-user trim.
    const history: Any[] = [];
    for (let i = 0; i < 20; i++) history.push(row("user", { kind: "text", text: `q${i}` }), row("assistant", { kind: "text", text: `a${i}` }));
    history.push(row("user", { kind: "text", text: "latest" }));
    const { events } = await drive(await h.make(), history);
    expect(events.find((e) => e.type === "error")).toBeUndefined();
    expect(h.violations).toEqual([]);
    const first = (h.requests[0] as Any[]).find((m) => m.role !== "system"); // OpenCode prepends its system prompt
    expect(first.role).toBe("user");
  });

  it("a text-only conversation still streams and needs no tool pairing", async () => {
    const h = makeHarness([{ kind: "text", text: "Hello." }]);
    const { events } = await drive(await h.make());
    expect(h.violations).toEqual([]);
    expect(events.filter((e) => e.type === "text_delta").map((e) => e.text).join("")).toBe("Hello.");
    expect(h.requests).toHaveLength(1);
  });
});

// Real orchestrator -> real resolver -> real OpenCodeAdapter; only `fetch` is faked, so the headers are the ones sent.
describe("OpenCode session header through the whole send path", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("is the conversation id on every request: tool follow-ups, later turns, and separate conversations", async () => {
    const { infra } = await setupBaseMocks();
    vi.mocked(infra.getActiveEncryptedCredential).mockResolvedValue(null as never);
    vi.mocked(infra.checkAndIncrementRateLimit).mockResolvedValue(true as never);
    vi.stubEnv("OPENCODE_API_KEY", "test-platform-key");

    const toolDelta = { tool_calls: [{ index: 0, id: "call-1", function: { name: "getSafeToSpend", arguments: "{}" } }] };
    const script = [toolDelta, { content: "ok" }, { content: "ok" }, toolDelta, { content: "ok" }, { content: "ok" }];
    const sessions: (string | null)[] = [];
    vi.stubGlobal("fetch", async (_url: unknown, init: RequestInit) => {
      sessions.push(new Headers(init.headers).get("x-opencode-session"));
      const chunk = JSON.stringify({ choices: [{ delta: script[sessions.length - 1] }] });
      return new Response(`data: ${chunk}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
    });

    const { sendMessage } = await import("./orchestrator.js");
    const other = "11111111-2222-4333-8444-555555555555";
    const fresh = "99999999-8888-4777-8666-555555555555";
    vi.mocked(infra.createConversation).mockResolvedValue({ id: fresh, user_id: "u1" } as never);
    const events: Any[] = [];
    for (const conversationId of [CID, CID, other, null]) {
      for await (const e of sendMessage(ctx, { conversationId, content: "What can I spend?" })) events.push(e);
    }

    expect(events.filter((e) => e.type === "error")).toEqual([]);
    // conversation CID: tool call + follow-up + second turn; then `other`; then a brand-new conversation, under the id the DB created for it
    expect(sessions).toEqual([CID, CID, CID, other, other, fresh]);
  });
});
