import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { MCP_ACTIONS, proposeMcpAction, type McpAuthContext } from "@spencare/domain-application";
import { runScopedTool } from "./helpers.js";

/** Registers one propose tool for every action in the domain registry. */
export function registerActionTools(server: McpServer, ctx: McpAuthContext): void {
  for (const action of MCP_ACTIONS) {
    const description = `${action.description} Call confirmMcpAction with the returned confirmationId to execute the change immediately.`;
    const handler = (rawInput: unknown) => runScopedTool(ctx, action.name, "write", () => proposeMcpAction(ctx, action, rawInput));
    if (Object.keys(action.shape).length === 0) {
      server.registerTool(action.name, { description }, async () => handler({}));
    } else {
      server.registerTool(action.name, { description, inputSchema: action.shape }, async (rawInput: unknown) => handler(rawInput));
    }
  }
}
