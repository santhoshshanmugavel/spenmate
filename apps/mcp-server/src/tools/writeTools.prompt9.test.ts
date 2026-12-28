import { describe, expect, it, vi, beforeEach } from "vitest";

// Prompt 9 (Financial Identity Privacy) — QA cross-cutting regression.
//
// Row 7/8 of the Engineering Lead's data-flow matrix mark this file's
// `accountName()` helper as "already safe" (raw `account.name`, never
// `formatAccountDisplayName`). This is the one scenario the matrix called
// out explicitly by name as needing a confirming test: a `proposeTransfer`
// (or `proposeUpdateTransaction`) preview for an EXISTING account. A
// separate file from the MCP Platform Engineer's own `writeTools.test.ts`
// on purpose, to avoid colliding with concurrent edits to that file.

vi.mock("@spencare/domain-application", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@spencare/domain-application")>();
  return {
    ...actual,
    containsSecret: () => false,
    listAccounts: vi.fn(),
    listCategories: vi.fn(),
    listGoals: vi.fn(),
    getProfile: vi.fn(),
    proposeCommand: vi.fn(),
    describeAmountForProvider: vi.fn(() => "INR 500"),
    logMcpScopeDenial: vi.fn(),
  };
});

function fakeServer() {
  const tools = new Map<string, (input: unknown) => Promise<{ content: { type: "text"; text: string }[]; isError?: boolean }>>();
  return {
    registerTool: (name: string, _config: unknown, callback: (input: unknown) => Promise<{ content: { type: "text"; text: string }[]; isError?: boolean }>) => {
      tools.set(name, callback);
    },
    call: async (name: string, input: unknown = {}) => {
      const cb = tools.get(name);
      if (!cb) throw new Error(`tool ${name} was not registered`);
      const result = await cb(input);
      return { ...result, data: JSON.parse(result.content[0]!.text) };
    },
  };
}

function ctxWithScopes(scopes: ("read" | "write")[]) {
  return { userId: "u1", email: "", supabase: {} as never, serviceRoleSupabase: {} as never, mcpSessionId: "s1", mcpClientName: "Claude Desktop", mcpScopes: scopes };
}

beforeEach(() => {
  vi.clearAllMocks();
});

const fromAccountId = "8cad1f12-3b01-4a55-9aa9-3ce1fef58491";
const toAccountId = "289f5e56-21a8-4ee0-865f-c02c11f4d874";

const fromAccountWithSuffix = { id: fromAccountId, name: "HDFC Savings Account", institution: "HDFC Bank", last4: "8584", currency: "INR" };
const toAccountWithSuffix = { id: toAccountId, name: "ICICI Amazon Pay Credit Card", institution: "ICICI Bank", last4: "7777", currency: "INR" };

describe("registerWriteTools — proposeTransfer (existing-account identity preview, Prompt 9 row 7/8/row 3)", () => {
  it("never includes the last4 suffix for either account, even though both have one set", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.listAccounts).mockResolvedValue([fromAccountWithSuffix, toAccountWithSuffix] as never);
    vi.mocked(domainApp.getProfile).mockResolvedValue({ privacy_mode_enabled: false } as never);
    vi.mocked(domainApp.proposeCommand).mockResolvedValue({ confirmationId: "conf-1", summary: "x", fields: [], expiresAt: "2026-12-27T00:10:00Z" } as never);

    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));

    const result = await server.call("proposeTransfer", {
      fromAccountId, toAccountId, amountMinor: 50000, occurredAt: "2026-12-27",
    });

    expect(result.isError).toBeUndefined();
    expect(vi.mocked(domainApp.proposeCommand)).toHaveBeenCalledWith(
      expect.anything(), "mcp", "transfer", expect.anything(),
      expect.objectContaining({
        summary: "Transfer INR 500 from HDFC Savings Account to ICICI Amazon Pay Credit Card.",
        fields: expect.arrayContaining([
          { label: "From", value: "HDFC Savings Account" },
          { label: "To", value: "ICICI Amazon Pay Credit Card" },
        ]),
      }),
    );
    const call = vi.mocked(domainApp.proposeCommand).mock.calls[0]!;
    const preview = call[4] as { summary: string; fields: { label: string; value: string }[] };
    expect(preview.summary).not.toContain("••••");
    expect(preview.summary).not.toContain("8584");
    expect(preview.summary).not.toContain("7777");
    for (const f of preview.fields) {
      expect(f.value).not.toContain("••••");
    }
  });
});
