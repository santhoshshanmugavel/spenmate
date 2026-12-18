import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import type { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadThinClientConfig, runStdioBridge, ThinClientConfigError } from "./thin-client.js";

const SRC = join(import.meta.dirname);

function env(overrides: Record<string, string | undefined>): NodeJS.ProcessEnv {
  return { ...overrides } as NodeJS.ProcessEnv;
}

describe("loadThinClientConfig", () => {
  it("requires SPENCARE_API_URL", () => {
    expect(() => loadThinClientConfig(env({ SPENCARE_MCP_TOKEN: "spc_mcp_x" }))).toThrow(ThinClientConfigError);
  });

  it("requires SPENCARE_MCP_TOKEN", () => {
    expect(() => loadThinClientConfig(env({ SPENCARE_API_URL: "https://spencare.vercel.app" }))).toThrow(ThinClientConfigError);
  });

  it("rejects an invalid URL", () => {
    expect(() => loadThinClientConfig(env({ SPENCARE_API_URL: "not a url", SPENCARE_MCP_TOKEN: "t" }))).toThrow(ThinClientConfigError);
  });

  it("rejects plain http for non-local hosts", () => {
    expect(() => loadThinClientConfig(env({ SPENCARE_API_URL: "http://spencare.vercel.app", SPENCARE_MCP_TOKEN: "t" }))).toThrow(ThinClientConfigError);
  });

  it("allows http for localhost", () => {
    const cfg = loadThinClientConfig(env({ SPENCARE_API_URL: "http://localhost:3000", SPENCARE_MCP_TOKEN: "t" }));
    expect(cfg.apiUrl).toBe("http://localhost:3000");
  });

  it("normalizes to the origin (drops path, query and trailing slash)", () => {
    const cfg = loadThinClientConfig(env({ SPENCARE_API_URL: "https://spencare.vercel.app/base?x=1", SPENCARE_MCP_TOKEN: "spc_mcp_abc" }));
    expect(cfg.apiUrl).toBe("https://spencare.vercel.app");
    expect(cfg.token).toBe("spc_mcp_abc");
  });
});

describe("runStdioBridge forwards to the authenticated API", () => {
  it("connects to /api/mcp with bearer auth and forwards listTools/callTool without local execution", async () => {
    const listTools = vi.fn().mockResolvedValue({ tools: [{ name: "getAccounts" }] });
    const callTool = vi.fn().mockResolvedValue({ content: [{ type: "text", text: "ok" }] });
    const clientConnect = vi.fn().mockResolvedValue(undefined);
    const api = { connect: clientConnect, listTools, callTool } as unknown as Client;

    const transportCtor = vi.fn((config: { apiUrl: string; token: string }) => ({ config } as unknown as StreamableHTTPClientTransport));

    const handlers: Array<{ fn: (req: unknown) => Promise<unknown> }> = [];
    const server = {
      setRequestHandler: (_schema: unknown, fn: (req: unknown) => Promise<unknown>) => {
        handlers.push({ fn });
      },
      connect: vi.fn().mockResolvedValue(undefined),
    } as unknown as Server;

    await runStdioBridge(
      env({ SPENCARE_API_URL: "https://spencare.vercel.app", SPENCARE_MCP_TOKEN: "spc_mcp_abc" }),
      {
        createClient: () => api,
        createTransport: transportCtor as never,
        createServer: () => server,
        createStdioTransport: () => ({}) as StdioServerTransport,
      },
    );

    expect(clientConnect).toHaveBeenCalledTimes(1);
    expect(transportCtor).toHaveBeenCalledWith({ apiUrl: "https://spencare.vercel.app", token: "spc_mcp_abc" });
    expect(handlers).toHaveLength(2);

    await expect(handlers[0]!.fn({})).resolves.toEqual({ tools: [{ name: "getAccounts" }] });
    const params = { name: "getAccounts", arguments: {} };
    await expect(handlers[1]!.fn({ params })).resolves.toEqual({ content: [{ type: "text", text: "ok" }] });
    expect(callTool).toHaveBeenCalledWith(params);
  });
});

describe("stdio runtime has no database authority", () => {
  const files = ["index.ts", "thin-client.ts"];
  const forbidden: Array<[string, RegExp]> = [
    ["supabase client", /@supabase/],
    ["privileged domain helpers", /@spencare\/domain/],
    ["service-role factory", /createServiceRole/],
    ["service-role env", /SUPABASE_SERVICE_ROLE_KEY/],
    ["legacy DB-backed auth", /\.\/auth/],
    ["legacy DB-backed tools", /\.\/tools/],
    ["legacy Supabase env", /SPENCARE_SUPABASE/],
  ];

  it.each(files)("%s does not import database-backed modules", (file) => {
    const source = readFileSync(join(SRC, file), "utf8");
    for (const [label, pattern] of forbidden) {
      expect(source, `${file} must not reference ${label}`).not.toMatch(pattern);
    }
  });
});
