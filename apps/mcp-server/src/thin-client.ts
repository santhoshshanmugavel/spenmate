import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

/**
 * A2b2 thin client: the stdio MCP process holds NO database credentials.
 *
 * It authenticates to the Spencare web API with the existing `spc_mcp`
 * bearer token and forwards MCP tool listing/calls over Streamable HTTP.
 * Every authorization decision (ownership, scopes, Privacy Mode, proposal
 * approval) stays in the server-side application; this process is only a
 * transport bridge between a local MCP client and `/api/mcp`.
 */

export class ThinClientConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ThinClientConfigError";
  }
}

export interface ThinClientConfig {
  /** Origin of the Spencare web application, e.g. https://spencare.vercel.app */
  apiUrl: string;
  /** Existing MCP bearer token (`spc_mcp_...`) from Settings -> MCP. */
  token: string;
}

export function loadThinClientConfig(env: NodeJS.ProcessEnv = process.env): ThinClientConfig {
  const rawUrl = env.SPENCARE_API_URL?.trim();
  const token = env.SPENCARE_MCP_TOKEN?.trim();
  if (!rawUrl) {
    throw new ThinClientConfigError(
      "SPENCARE_API_URL is not set. Point it at your Spencare web application (for example https://spencare.vercel.app).",
    );
  }
  if (!token) {
    throw new ThinClientConfigError(
      "SPENCARE_MCP_TOKEN is not set. Generate a token in Spencare (Settings -> MCP) and set it in this server's environment.",
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ThinClientConfigError("SPENCARE_API_URL is not a valid URL.");
  }
  const isLocal =
    parsed.hostname === "localhost" ||
    parsed.hostname === "127.0.0.1" ||
    parsed.hostname === "[::1]" ||
    parsed.hostname === "::1";
  if (parsed.protocol !== "https:" && !isLocal) {
    throw new ThinClientConfigError("SPENCARE_API_URL must use https (http is allowed only for localhost).");
  }
  // Normalize to the origin so a path or query can never corrupt the /api/mcp endpoint.
  return { apiUrl: parsed.origin, token };
}

export function createApiClient(): Client {
  return new Client(
    { name: "spencare-mcp-thin-client", version: "0.0.1" },
    { capabilities: {} },
  );
}

export function createApiTransport(config: ThinClientConfig): StreamableHTTPClientTransport {
  return new StreamableHTTPClientTransport(new URL(`${config.apiUrl}/api/mcp`), {
    requestInit: {
      headers: { Authorization: `Bearer ${config.token}` },
    },
  });
}

function createBridgeServer(): Server {
  return new Server(
    { name: "spencare", version: "0.0.1" },
    { capabilities: { tools: {} } },
  );
}

/** Injectable factories so the bridge can be tested without network or SDK side effects. */
export interface BridgeDeps {
  createClient?: () => Client;
  createTransport?: (config: ThinClientConfig) => StreamableHTTPClientTransport;
  createServer?: () => Server;
  createStdioTransport?: () => StdioServerTransport;
}

/**
 * Bridges a local stdio MCP client to the authenticated Spencare `/api/mcp`
 * endpoint. Tool calls are forwarded verbatim; nothing is executed locally.
 */
export async function runStdioBridge(
  env: NodeJS.ProcessEnv = process.env,
  deps: BridgeDeps = {},
): Promise<void> {
  const config = loadThinClientConfig(env);

  const api = (deps.createClient ?? createApiClient)();
  await api.connect((deps.createTransport ?? createApiTransport)(config));

  const server = (deps.createServer ?? createBridgeServer)();

  server.setRequestHandler(ListToolsRequestSchema, async () => api.listTools());
  server.setRequestHandler(CallToolRequestSchema, async (request) => api.callTool(request.params));

  await server.connect((deps.createStdioTransport ?? (() => new StdioServerTransport()))());
}
