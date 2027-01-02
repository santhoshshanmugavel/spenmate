import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { McpAuthContext } from "@spencare/domain-application";
import { registerReadTools } from "./tools/readTools.js";
import { registerWriteTools } from "./tools/writeTools.js";
import { registerActionTools } from "./tools/actionTools.js";
import { registerConsentTools, type ConsentOptions } from "./tools/consent.js";
import { registerVehicleEpfoReadTools } from "./tools/reads/vehicleEpfo.js";
import { registerAccountCreditReadTools } from "./tools/reads/accountCredit.js";
import { registerPlanningPreferenceReadTools } from "./tools/reads/planningPreference.js";
import { SERVER_INSTRUCTIONS } from "./instructions.js";

/** Bump when the tool list or a tool's behaviour changes, so clients can tell. */
export const SERVER_INFO = { name: "spencare", version: "0.3.0" } as const;

type ToolKind = "read" | "propose";

function annotationsFor(kind: ToolKind, name: string) {
  if (name === "confirmMcpAction") return { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };
  if (name === "cancelPendingAction") return { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  if (kind === "read" || name === "getActionStatus") return { readOnlyHint: true, openWorldHint: false };
  // A proposal only stages a change; approval is what applies it.
  return { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
}

/** The one place annotations are applied, so no tool can ship without them. */
function annotated(server: McpServer, kind: ToolKind): McpServer {
  return {
    server: server.server,
    registerTool: (name: string, config: Record<string, unknown>, handler: never) =>
      server.registerTool(name, { ...config, annotations: annotationsFor(kind, name) } as never, handler),
  } as unknown as McpServer;
}

/** Both transports (stdio and remote HTTP) serve exactly this tool set. */
export function registerSpenmateTools(server: McpServer, ctx: McpAuthContext, options: ConsentOptions = {}): void {
  const reads = annotated(server, "read");
  registerReadTools(reads, ctx);
  registerVehicleEpfoReadTools(reads, ctx);
  registerAccountCreditReadTools(reads, ctx);
  registerPlanningPreferenceReadTools(reads, ctx);

  const writes = annotated(server, "propose");
  registerWriteTools(writes, ctx);
  registerActionTools(writes, ctx);
  registerConsentTools(writes, ctx, options);
}

export function createSpenmateMcpServer(ctx: McpAuthContext, options: ConsentOptions = {}): McpServer {
  const server = new McpServer(SERVER_INFO, { instructions: SERVER_INSTRUCTIONS });
  registerSpenmateTools(server, ctx, options);
  return server;
}
