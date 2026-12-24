import { describe, expect, it, vi } from "vitest";
import { FakeAiProviderAdapter } from "./adapters/fakeAdapter.js";

// This file exists only to exercise the LIVE tool-result path. It mocks the
// external dependencies (domain packages and the tool registry) but keeps the
// real orchestrator, redaction and serialization logic. Because Vitest runs
// each test file in its own module graph, these mocks never affect
// orchestrator.test.ts.

vi.mock("@spencare/domain-application", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@spencare/domain-application")>();
  return {
    getProfile: vi.fn(),
    getSafeToSpend: vi.fn(),
    getNetWorth: vi.fn(),
    getDashboardSummary: vi.fn(),
    listAccounts: vi.fn(),
    listTransactions: vi.fn(),
    listGmailDerivedTransactionIds: vi.fn().mockResolvedValue([]),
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
  decryptSecret: vi.fn(),
  getCategorySpending: vi.fn(),
}));

const { executeToolMock } = vi.hoisted(() => ({ executeToolMock: vi.fn() }));
vi.mock("./tools/registry.js", () => ({
  getToolDefinitions: () => [],
  executeTool: (...args: unknown[]) => executeToolMock(...args),
}));

const { Money } = await import("@spencare/domain-core");
const app = await import("@spencare/domain-application");
const infra = await import("@spencare/domain-infra");
const { sendMessage } = await import("./orchestrator.js");

const ctx = { userId: "u1", email: "a@b.com", supabase: {} as never, serviceRoleSupabase: {} as never };
const CID = "289f5e56-21a8-4ee0-865f-c02c11f4d874";

function setup(privacyModeEnabled: boolean) {
  vi.mocked(app.getProfile).mockResolvedValue({ privacy_mode_enabled: privacyModeEnabled, preferred_currency: "INR" } as never);
  vi.mocked(app.getSafeToSpend).mockResolvedValue({
    state: "balance_only", amount: Money.fromMinorUnits(0n, "INR"), availableBalance: Money.fromMinorUnits(0n, "INR"),
    goalReservedTotal: Money.zero("INR"), cardPaymentReservedTotal: Money.zero("INR"), upcomingBillsTotal: Money.zero("INR"),
    commitmentReservedTotal: Money.zero("INR"), ownedSpendableTotal: Money.fromMinorUnits(0n, "INR"), creditAvailableTotal: Money.zero("INR"),
  } as never);
  vi.mocked(app.getNetWorth).mockResolvedValue({ netWorth: Money.zero("INR"), totalAssets: Money.zero("INR"), totalLiabilities: Money.zero("INR") } as never);
  vi.mocked(app.listAccounts).mockResolvedValue([] as never);
  vi.mocked(app.listBudgetsWithUsage).mockResolvedValue([] as never);
  vi.mocked(app.listCategories).mockResolvedValue([] as never);
  vi.mocked(app.listGoals).mockResolvedValue([] as never);
  vi.mocked(app.getUpcomingBills).mockResolvedValue([] as never);
  vi.mocked(app.getCashFlowOverview).mockResolvedValue({ incomeMinor: 0, expenseMinor: 0, netMinor: 0 } as never);
  vi.mocked(infra.getConversation).mockResolvedValue({ id: CID, user_id: "u1", title: null, created_at: "", updated_at: "", archived_at: null } as never);
  vi.mocked(infra.createConversation).mockResolvedValue({ id: CID, user_id: "u1", title: null, created_at: "", updated_at: "", archived_at: null } as never);
  vi.mocked(infra.listMessages).mockResolvedValue([] as never);
  vi.mocked(infra.insertMessage).mockImplementation(async (_c, cid, role, content) => ({ id: "m", conversation_id: cid, role, content, created_at: "" }) as never);
  vi.mocked(infra.touchConversation).mockResolvedValue(undefined as never);
}

function adapterForLiveToolCall() {
  return new FakeAiProviderAdapter([
    { kind: "tool_call", id: "call-1", name: "getGoalProgress", arguments: { goalId: "g1" } },
    { kind: "text", text: "done" },
  ]);
}

const originalResult = {
  amountMinor: 73421,
  outstandingMinor: 12000,
  note: "₹1,000 spent",
  count: 3,
  ok: true,
  nothing: null,
  nested: { balance_minor: 500000 },
  items: [{ availableCreditMinor: 9000, name: "card" }],
};

describe("SEC-14 F3 live tool-result boundary (isolated)", () => {
  it("redacts a live tool result before the next provider call", async () => {
    setup(true);
    executeToolMock.mockReset();
    executeToolMock.mockResolvedValue({ toolName: "getGoalProgress", isWrite: false, isError: false, result: originalResult });
    const fake = adapterForLiveToolCall();
    for await (const _ of sendMessage(ctx, { conversationId: CID, content: "how am I doing?" }, { adapterOverride: fake })) { /* drain */ }

    expect(executeToolMock).toHaveBeenCalledTimes(1);
    expect(fake.receivedCalls.length).toBe(2);
    const payload = JSON.stringify(fake.receivedCalls[1]!.messages);
    expect(payload).not.toContain("73421");
    expect(payload).not.toContain("12000");
    expect(payload).not.toContain("500000");
    expect(payload).not.toContain("1,000");
    expect(payload).toContain("count");
    expect(payload).toContain("ok");
    expect(originalResult.amountMinor).toBe(73421);

    // Structural (type-preserving) assertions on the live tool message.
    const liveToolMsg = (fake.receivedCalls[1]!.messages as Array<{ role: string; content: string }>)
      .find((m) => m.role === "tool" && m.content.includes("count"))!;
    const parsed = JSON.parse(liveToolMsg.content) as typeof originalResult;
    expect(parsed.count).toBe(3);
    expect(parsed.ok).toBe(true);
    expect(parsed.nothing).toBeNull();
    expect(parsed.items[0]!.name).toBe("card");
    expect(parsed.amountMinor).toBe("***");
  });

  it("preserves the live tool result when Privacy Mode is OFF", async () => {
    setup(false);
    executeToolMock.mockReset();
    executeToolMock.mockResolvedValue({ toolName: "getGoalProgress", isWrite: false, isError: false, result: originalResult });
    const fake = adapterForLiveToolCall();
    for await (const _ of sendMessage(ctx, { conversationId: CID, content: "how am I doing?" }, { adapterOverride: fake })) { /* drain */ }
    const payload = JSON.stringify(fake.receivedCalls[1]!.messages);
    expect(payload).toContain("73421");
  });
});


// ---------------------------------------------------------------------------
// SEC-14 / R1 residual closure (Prompt 23), 6.4 / 6.5 / 6.7. These feed RAW
// values (bigint, class instances, accessors, exotic objects) into the LIVE
// tool-result path, which a JSON-backed history replay cannot carry, and
// inspect the exact messages handed to the provider adapter on the next call.
// ---------------------------------------------------------------------------
async function liveOutgoing(result: unknown, privacyModeEnabled = true) {
  setup(privacyModeEnabled);
  executeToolMock.mockReset();
  executeToolMock.mockResolvedValue({ toolName: "getGoalProgress", isWrite: false, isError: false, result });
  const fake = adapterForLiveToolCall();
  const events: unknown[] = [];
  for await (const event of sendMessage(ctx, { conversationId: CID, content: "how am I doing?" }, { adapterOverride: fake })) events.push(event);
  const messages = fake.receivedCalls[1]!.messages as Array<{ role: string; content: string }>;
  const toolMessage = messages.find((m) => m.role === "tool")!;
  return { events, outgoing: JSON.stringify(messages), tool: JSON.parse(toolMessage.content) as Record<string, unknown> };
}

describe("SEC-14 R1 residual 6.4 -- bigint on the live provider boundary", () => {
  it("masks sensitive AND unclassified bigints, never serialises or converts them to Number, and leaves the input untouched", async () => {
    const result = { amountMinor: 73421n, balance_minor: 100000n, mystery: 55555n, nested: { limitMinor: 999999999999999999999n } };
    const { tool, outgoing, events } = await liveOutgoing(result);
    expect(events.some((e) => (e as { type?: string }).type === "error")).toBe(false);
    expect(tool).toEqual({ amountMinor: "***", balance_minor: "***", mystery: "***", nested: { limitMinor: "***" } });
    expect(outgoing).not.toMatch(/73421|100000|55555|999999999999999999999/);
    expect(result.amountMinor).toBe(73421n);
  });

  it("masks a Money domain value object (own minorUnits bigint) while keeping its currency visible", async () => {
    const money = Money.fromMinorUnits(7342100n, "INR");
    const { tool, outgoing } = await liveOutgoing({ total: money, nested: { held: money } });
    expect(tool).toEqual({ total: { minorUnits: "***", currency: "INR" }, nested: { held: { minorUnits: "***", currency: "INR" } } });
    expect(outgoing).not.toContain("7342100");
  });
});

describe("SEC-14 R1 residual 6.5 -- class instances and non-plain objects on the live provider boundary", () => {
  it("inspects class instances, nested instances, subclasses, custom prototypes and arrays of them through own data properties", async () => {
    class FinancialRecord { amountMinor = "73,421"; description = "Monthly payment"; }
    class Inner { balance = "1 234.56"; label = "inner"; }
    class Outer { inner = new Inner(); note = "paid"; }
    class Sub extends FinancialRecord { extra = "12,345"; }
    const protoChild = Object.create({ inherited: "1,234" }) as Record<string, unknown>;
    protoChild.amountMinor = 55555;
    protoChild.title = "proto";
    const result = { rec: new FinancialRecord(), outer: new Outer(), sub: new Sub(), protoChild, list: [new FinancialRecord(), { amountMinor: 1, name: "n" }] };
    const { tool, outgoing } = await liveOutgoing(result);
    expect(tool.rec).toBe("***");
    expect(tool.outer).toBe("***");
    expect(tool.sub).toBe("***");
    expect(tool.protoChild).toBe("***");
    expect(tool.list).toEqual(["***", { amountMinor: "***", name: "***" }]);
    expect(outgoing).not.toMatch(/73,421|1 234\.56|12,345|55555|1,234/);
  });

  it("never invokes an accessor property, own or inherited, including one that throws or a toStringTag getter", async () => {
    const spy = vi.fn(() => "73,421");
    const throwing = vi.fn(() => { throw new Error("boom"); });
    const tag = vi.fn(() => "Object");
    const withAccessors = { name: "acc", get amountMinor() { return spy(); }, get other() { return throwing(); } };
    class Lazy { name = "lazy"; get amountMinor() { return spy(); } }
    class Tagged { name = "tagged"; get [Symbol.toStringTag]() { return tag(); } }
    const { tool, outgoing } = await liveOutgoing({ withAccessors, lazy: new Lazy(), tagged: new Tagged() });
    expect(spy).not.toHaveBeenCalled();
    expect(throwing).not.toHaveBeenCalled();
    expect(tag).not.toHaveBeenCalled();
    expect(tool.withAccessors).toEqual({ name: "***", amountMinor: "***", other: "***" });
    expect(tool.lazy).toBe("***");
    expect(tool.tagged).toBe("***"); // tagged objects are exotic: fail closed
    expect(outgoing).not.toContain("73,421");
  });

  it("keeps a Date as the ISO string JSON would emit, masks it under a financial key, and maps an invalid Date to null", async () => {
    const d = new Date("2026-12-19T10:00:00.000Z");
    const { tool } = await liveOutgoing({ occurredAt: d, balanceAsOf: d, amountMinor: d, broken: new Date("nope") });
    expect(tool).toEqual({ occurredAt: "2026-12-19T10:00:00.000Z", balanceAsOf: "2026-12-19T10:00:00.000Z", amountMinor: "***", broken: null });
  });

  it("fails closed on exotic objects, cycles, over-deep nesting and throwing proxies, and cannot be used for prototype pollution", async () => {
    const cyc: Record<string, unknown> = { name: "loop", amountMinor: 73421 };
    cyc.self = cyc;
    let deep: unknown = { amountMinor: 424242 };
    for (let i = 0; i < 40; i += 1) deep = { child: deep };
    const proxy = new Proxy({}, { ownKeys() { throw new Error("trap"); } });
    const protoTrap = new Proxy({}, { getPrototypeOf() { throw new Error("trap"); } });
    const polluted = JSON.parse('{"__proto__":{"amountMinor":909090},"ok":"fine"}') as unknown;
    const result = {
      map: new Map([["amountMinor", 73421]]), set: new Set([73421]), bytes: new Uint8Array([7, 3, 4, 2, 1]),
      boxed: new Number(73421), cyc, deep, proxy, protoTrap, title: "visible", polluted, fn: () => 73421, sym: Symbol("x"),
    };
    const { tool, outgoing } = await liveOutgoing(result);
    expect(tool.map).toBe("***");
    expect(tool.set).toBe("***");
    expect(tool.bytes).toBe("***");
    expect(tool.boxed).toBe("***");
    expect(tool.proxy).toBe("***");
    expect(tool.protoTrap).toBe("***"); // a hostile trap masks only its own node...
    expect(tool.title).toBe("visible"); // ...never its siblings
    expect(tool.cyc).toEqual({ name: "***", amountMinor: "***", self: "***" });
    expect(JSON.stringify(tool.deep)).toContain('"***"');
    expect("fn" in tool).toBe(false);
    expect("sym" in tool).toBe(false);
    expect(outgoing).not.toMatch(/73421|424242|909090/);
    expect(({} as Record<string, unknown>).amountMinor).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, "amountMinor")).toBe(false);
    expect(cyc.amountMinor).toBe(73421); // input never mutated
  });

  it("still applies structural fail-closed masking when Privacy Mode is OFF (no optional masking)", async () => {
    class FinancialRecord { amountMinor = "73,421"; description = "Monthly payment"; }
    const { tool } = await liveOutgoing({ rec: new FinancialRecord() }, false);
    expect(tool.rec).toBe("***");
  });
});

describe("SEC-14 R1 residual 6.7 -- RETENTION CONTRACT characterisation (LA-04, owner decision pending)", () => {
  // This test PINS today's behaviour so it cannot change silently: the
  // orchestrator persists tool arguments and tool results to `ai_messages`
  // exactly as received, and only the PROVIDER-bound copy is redacted. Under
  // Privacy Mode the read tools already mask their own output upstream, but
  // the orchestrator itself does not. Changing retention is a product /
  // privacy decision -- update this test only together with that decision.
  it("persists RAW tool arguments and the RAW tool result at rest while the provider receives neither", async () => {
    setup(true);
    vi.mocked(infra.insertMessage).mockClear(); // this file does not clear mocks between tests
    executeToolMock.mockReset();
    const raw = { amountMinor: 73421, outstandingMinor: 12000, note: "₹1,000 spent" };
    executeToolMock.mockResolvedValue({ toolName: "getGoalProgress", isWrite: false, isError: false, result: raw });
    const fake = new FakeAiProviderAdapter([
      { kind: "tool_call", id: "call-1", name: "getGoalProgress", arguments: { goalId: "g1", amountMinor: 55555 } },
      { kind: "text", text: "done" },
    ]);
    for await (const _ of sendMessage(ctx, { conversationId: CID, content: "how am I doing?" }, { adapterOverride: fake })) { /* drain */ }

    const rows = vi.mocked(infra.insertMessage).mock.calls.map((call) => ({ role: call[2], content: call[3] as unknown as Record<string, unknown> }));
    const persistedCall = rows.find((r) => r.content.kind === "tool_call");
    const persistedResult = rows.find((r) => r.content.kind === "tool_result");
    expect(persistedCall?.content.arguments).toEqual({ goalId: "g1", amountMinor: 55555 });
    expect(persistedResult?.content.result).toEqual(raw);

    expect(JSON.stringify(fake.receivedCalls[1]!.messages)).not.toMatch(/73421|12000|55555|1,000/);
  });

  it("persists the confirmation_reference preview as given (raw), while the provider copy is redacted", async () => {
    setup(true);
    vi.mocked(infra.insertMessage).mockClear();
    executeToolMock.mockReset();
    const proposal = {
      confirmationId: "conf-1", summary: "Add expense of ₹73,421", fields: [{ label: "Amount", value: "₹73,421" }], expiresAt: "2026-12-20T00:00:00.000Z",
    };
    executeToolMock.mockResolvedValue({ toolName: "proposeAddExpense", isWrite: true, isError: false, result: proposal });
    const fake = new FakeAiProviderAdapter([
      { kind: "tool_call", id: "call-1", name: "proposeAddExpense", arguments: { amountMinor: 7342100 } },
      { kind: "text", text: "done" },
    ]);
    for await (const _ of sendMessage(ctx, { conversationId: CID, content: "add it" }, { adapterOverride: fake })) { /* drain */ }

    const rows = vi.mocked(infra.insertMessage).mock.calls.map((call) => ({ role: call[2], content: call[3] as unknown as Record<string, unknown> }));
    const persistedPreview = rows.find((r) => r.content.kind === "confirmation_reference");
    expect(persistedPreview?.content.preview).toEqual(proposal); // raw at rest: LA-04 owner decision
    expect(JSON.stringify(fake.receivedCalls[1]!.messages)).not.toContain("73,421");
  });
});
