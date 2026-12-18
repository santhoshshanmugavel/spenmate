#!/usr/bin/env node
import { runStdioBridge } from "./thin-client.js";

/**
 * Spencare MCP server entrypoint (A2b2 thin client).
 *
 * TRANSPORT: stdio toward the local MCP client; Streamable HTTP toward the
 * Spencare web API (`/api/mcp`). This process holds no database
 * credentials and performs no financial or authorization logic - it only
 * bridges MCP requests. Authentication, ownership, Privacy Mode, proposal
 * approval and execution all happen server-side in the Spencare web app.
 *
 * Environment:
 * - SPENCARE_API_URL: base URL of the Spencare web application.
 * - SPENCARE_MCP_TOKEN: MCP bearer token from Settings -> MCP.
 */
async function main() {
  await runStdioBridge();
  // stdout is owned entirely by the MCP transport from this point on --
  // never console.log anything else. Diagnostics go to stderr only.
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : "Unknown startup error.";
  console.error(`Spencare MCP server failed to start: ${message}`);
  process.exit(1);
});
