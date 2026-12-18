import { describe, expect, it, vi } from "vitest";

/**
 * Remote-transport discovery: unlike route.test.ts, this keeps the REAL
 * registerReadTools/registerWriteTools and only fakes auth + rate limiting,
 * so it proves what /api/mcp actually lists to a client.
 */
vi.mock("@spencare/mcp-server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@spencare/mcp-server")>();
  return {
    ...actual,
    resolveMcpAuthContextFromToken: vi.fn(async () => ({
      userId: "user-1",
      email: "user@example.test",
      supabase: {},
      serviceRoleSupabase: {},
      mcpSessionId: "session-1",
      mcpClientName: "Discovery Test",
      mcpScopes: ["read", "write"],
    })),
  };
});

vi.mock("@spencare/domain-application", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@spencare/domain-application")>();
  return {
    ...actual,
    checkRateLimit: vi.fn(async () => true),
  };
});

vi.mock("@/lib/supabase/service", () => ({
  createServiceRoleSupabaseClient: vi.fn(() => ({})),
}));

function mcpRequest(body: unknown, authHeader = "Bearer valid-test-token"): Request {
  const headers = new Headers({
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    authorization: authHeader,
  });
  return new Request("http://localhost:3000/api/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

const INITIALIZE = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "test-client", version: "1.0.0" },
  },
};

const LIST_TOOLS = { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} };

describe("POST /api/mcp tool discovery", () => {
  it("lists only the retained MCP write tools alongside the read tools", async () => {
    const { POST } = await import("./route.js");

    const initialized = await POST(mcpRequest(INITIALIZE));
    expect(initialized.status).toBe(200);

    const response = await POST(mcpRequest(LIST_TOOLS));
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      result?: { tools?: { name: string }[] };
      error?: unknown;
    };
    expect(body.error).toBeUndefined();
    const names = (body.result?.tools ?? []).map((tool) => tool.name);

    expect(names).toContain("proposeTransfer");
    expect(names).toContain("cancelPendingAction");
    for (const removed of [
      "confirmPendingAction",
      "proposeAddExpense",
      "proposeAddIncome",
      "proposeUpdatePrivacyMode",
      "proposeRevokeMcpSession",
      "proposeCreatePlan",
    ]) {
      expect(names, `${removed} must not be discoverable`).not.toContain(removed);
    }
  });
});
