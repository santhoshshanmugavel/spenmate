import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { MCP_ACTIONS } from "@spencare/domain-application";
import { createSpenmateMcpServer, SERVER_INFO } from "../server.js";

/**
 * docs/mcp/tool-inventory.md is the authoritative list of MCP tools. It is
 * generated here from what the server really lists, so it can't drift. After
 * changing tools: `pnpm --filter @spencare/mcp-server exec vitest run src/tools/inventory.test.ts -u`.
 */

const LIFECYCLE: Record<string, string> = {
  confirmMcpAction: "Executes a pending proposal immediately. A small set of operations (transfers, privacy settings, profile) return the web approval link instead.",
  cancelPendingAction: "Cancels a pending proposal made by the same connection.",
  getActionStatus: "Reports whether a proposal is waiting, confirmed, declined, failed or expired.",
};

/** Proposals that always require the Spenmate web approval page (cannot execute in-chat). */
const WEB_ONLY_PROPOSALS = new Set(["proposeTransfer"]);

const NOTES = `## Related tools that are not aliases

There are no alias tools. These pairs look alike and do different things:

| Tool | Difference |
| --- | --- |
| \`proposeMarkCommitmentPaid\` / \`proposePayCommitmentOccurrence\` | Status only, no expense / records the expense and schedules the next one |
| \`proposeMarkBillPaid\` / \`proposeMatchBillPayment\` | Records a new payment / links a transaction that already exists |
| \`proposeArchiveGoal\` / \`proposeCompleteGoal\` / \`proposeDeleteGoal\` | Hide / mark reached / remove |
| \`proposeCorrectAccountBalance\` / \`proposeUpdateAccount\` | Overwrites the balance / edits account details |
| \`listBills\` / \`listBillDefinitions\` | Predicted occurrences / the bill definitions |

## Internal, not callable by a client

| Item | Why |
| --- | --- |
| \`confirm_mcp_command_service\`, \`confirm_approved_mcp_transfer\` (database) | Service role only; run after an approval |
| Smart Save capture and release | Run by the system, never on request |

## Restricted: not exposed by design

| Capability | Reason |
| --- | --- |
| Privacy Mode, password, 2FA, connected accounts, AI provider keys, Spensa AI consent | Security and privacy settings stay under the user's direct control |
| Revoking or creating MCP tokens, OAuth consent | A client must not manage its own access |
| Delete account (user) | The canonical command erases the whole user and all history |
| Switching off a notification channel, quiet hours | Would also silence security alerts |
| Choosing Smart Save source accounts | Starts automatic reservation from real accounts |
| Secrets of any kind | Never readable |

## Disabled or not built

| Capability | Reason |
| --- | --- |
| Bulk transaction import | Unfinished: a database migration exists on another branch, the tool code is not committed |
| Loans | No commands or screens on this branch |
| File uploads: vehicle photos and documents, receipts, statements, EPFO passbook import and confirm | Need file bytes and a review screen |
| Gmail connect, sync and review | Feature gated off |
| Standalone credit limit change | No canonical application command |
| Advancing a contribution plan, choosing which transfer paid a card statement | The app itself offers no such action |
| \`confirmPendingAction\` and direct-write vehicle, goal and bill tools (removed) | Executed without the user's approval |
`;

async function listTools() {
  const ctx = { userId: "u", email: "", mcpScopes: ["read", "write"], mcpSessionId: "s", mcpClientName: "inventory", supabase: {}, serviceRoleSupabase: {} };
  const server = createSpenmateMcpServer(ctx as never);
  const client = new Client({ name: "inventory", version: "1" });
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  const { tools } = await client.listTools();
  await client.close();
  return tools.sort((a, b) => a.name.localeCompare(b.name));
}

const firstSentence = (text = "") => (text.split(/(?<=\.)\s+(?=[A-Z])/)[0] ?? "").replace(/\|/g, "/");

describe("MCP tool inventory", () => {
  it("matches docs/mcp/tool-inventory.md", async () => {
    const tools = await listTools();
    const registry = new Set(MCP_ACTIONS.map((action) => action.name));
    const destructive = new Set(MCP_ACTIONS.filter((action) => action.destructive).map((action) => action.name));

    const lifecycle = tools.filter((tool) => tool.name in LIFECYCLE);
    const reads = tools.filter((tool) => tool.annotations?.readOnlyHint && !(tool.name in LIFECYCLE));
    const writes = tools.filter((tool) => !tool.annotations?.readOnlyHint && !(tool.name in LIFECYCLE));

    // Every write is a proposal, and every registry action is registered.
    expect(writes.filter((tool) => !tool.name.startsWith("propose"))).toEqual([]);
    expect([...registry].filter((name) => !writes.some((tool) => tool.name === name))).toEqual([]);

    const doc = [
      "# Spenmate MCP tool inventory",
      "",
      "Generated by `apps/mcp-server/src/tools/inventory.test.ts`. Do not edit by hand.",
      "",
      `Server \`${SERVER_INFO.name}\` ${SERVER_INFO.version}. Both transports serve the same ${tools.length} tools: ` +
        `${reads.length} read, ${writes.length} propose, ${lifecycle.length} lifecycle.`,
      "",
      "Read tools need the `read` scope. Propose tools need `write`. Call confirmMcpAction with the returned confirmationId to execute immediately; a small set (transfers, privacy/security settings) return an approval link instead.",
      "",
      "## Lifecycle",
      "",
      "| Tool | Behaviour |",
      "| --- | --- |",
      ...lifecycle.map((tool) => `| \`${tool.name}\` | ${LIFECYCLE[tool.name]} |`),
      "",
      "## Read",
      "",
      "| Tool | Returns |",
      "| --- | --- |",
      ...reads.map((tool) => `| \`${tool.name}\` | ${firstSentence(tool.description)} |`),
      "",
      "## Propose",
      "",
      "\"Direct\" means confirmMcpAction executes the action immediately in any MCP client. \"Web\" means the Spenmate web approval page is required (transfers, privacy/security settings).",
      "",
      "| Tool | Approval | Executes through | Removes or is permanent |",
      "| --- | --- | --- | --- |",
      ...writes.map((tool) => {
        const isRegistry = registry.has(tool.name);
        const approval = WEB_ONLY_PROPOSALS.has(tool.name) ? "Web" : "Direct";
        const removes = destructive.has(tool.name) || /^propose(Delete|Remove)/.test(tool.name) ? "Yes" : "";
        return `| \`${tool.name}\` | ${approval} | ${isRegistry ? "Application command" : "Confirmation function"} | ${removes} |`;
      }),
      "",
      NOTES,
    ].join("\n");

    await expect(doc).toMatchFileSnapshot("../../../../docs/mcp/tool-inventory.md");
  });

  it("no tool description contains stale pre-direct-action approval language", async () => {
    const tools = await listTools();
    // These are the exact stale strings removed from actionTools.ts and writeTools.ts.
    // Domain module action.description fields may still contain "Nothing changes until
    // the user approves in Spenmate" (without "it") as embedded prose — that is tracked
    // separately. This test guards against re-introducing the tool-layer strings.
    const stalePatterns = [
      "MCP cannot confirm",
      "Returns a pending proposal with an approval link; nothing changes until the user approves it in Spenmate",
      "approvalPath where the user approves it in Spenmate",
    ];
    const violations: string[] = [];
    for (const tool of tools) {
      for (const pattern of stalePatterns) {
        if (tool.description?.toLowerCase().includes(pattern.toLowerCase())) {
          violations.push(`${tool.name}: contains "${pattern}"`);
        }
      }
    }
    expect(violations).toEqual([]);
  });
});
