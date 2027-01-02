import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  confirmMcpPendingCommand,
  getProposal,
  isMcpActionCommandType,
  type McpAuthContext,
} from "@spencare/domain-application";
import { approvalLinks, runScopedTool } from "./helpers.js";
import { McpToolError } from "../errors.js";

/**
 * Direct-action consent gate.
 *
 * The user's write-scoped MCP session (created explicitly in Spenmate Settings
 * → MCP → Connect) is the authorization for supported write operations. When
 * the model calls confirmMcpAction for a non-webOnly type, the action executes
 * immediately — no elicitation prompt, no web approval link.
 *
 * WEB_ONLY_COMMAND_TYPES are the small set of operations that genuinely require
 * the full Spenmate web UI (e.g. transfers require a separate approval SQL
 * path; privacy and security settings belong in the settings UI). For these,
 * the model receives the web approval link with a clear explanation.
 *
 * This architecture works identically on stdio (Claude Desktop) and remote HTTP
 * transports (ChatGPT, Claude.ai). The write-scoped session IS the
 * authorization; no per-action user interaction is required.
 */

/**
 * Operations that always require the Spenmate web page.
 * Registry actions (mcpAction:*) and budget types execute through the
 * TypeScript path in confirmMcpPendingCommand and are NOT webOnly here.
 */
const WEB_ONLY_COMMAND_TYPES = new Set([
  "transfer",          // dedicated SQL approval path; requires web page
  "reverseRefund",     // complex financial reversal; requires Spenmate UI context
  "updatePrivacyMode", // privacy toggle is user-controlled in Settings only
  "revokeMcpSession",  // revoking the active session through itself is disallowed
  "updateProfile",     // profile/privacy fields require authenticated Settings UI
]);

function awaitingApproval(ctx: McpAuthContext, confirmationId: string, reason: string) {
  return {
    executed: false,
    status: "awaiting_user_approval",
    message: reason,
    confirmationId,
    ...approvalLinks(ctx, confirmationId),
  };
}

/**
 * Options passed to registerConsentTools. Empty for now; preserved so call
 * sites don't change if options are added later.
 */
export interface ConsentOptions {}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function registerConsentTools(server: McpServer, ctx: McpAuthContext, _options: ConsentOptions = {}): void {
  server.registerTool(
    "confirmMcpAction",
    {
      description:
        "Execute a pending proposal from a propose* tool. " +
        "The action runs immediately — no approval prompt or web page needed for supported operations. " +
        "A small set of operations (transfers, privacy settings, profile) always return an approval link instead; " +
        "report that link to the user. " +
        "Only report success when the result has executed: true.",
      inputSchema: { confirmationId: z.string().uuid() },
    },
    async (rawInput: { confirmationId: string }) =>
      runScopedTool(ctx, "confirmMcpAction", "write", async () => {
        const { confirmationId } = rawInput;
        const pending = await getProposal(ctx, confirmationId);
        if (!pending || pending.source !== "mcp" || pending.mcp_session_id !== ctx.mcpSessionId) {
          throw new McpToolError("NOT_FOUND", "That proposal wasn't found for this connection.");
        }
        if (pending.status !== "pending") {
          throw new McpToolError("CONFIRMATION_REPLAYED", `That proposal is already ${pending.status}. Check getActionStatus.`);
        }
        if (new Date(pending.expires_at).getTime() <= Date.now()) {
          throw new McpToolError("CONFIRMATION_EXPIRED", "That proposal has expired. Propose it again.");
        }

        // Transfers and a small set of sensitive types require the Spenmate web page.
        if (WEB_ONLY_COMMAND_TYPES.has(pending.command_type)) {
          const reasons: Record<string, string> = {
            transfer: "Transfers require web approval for security. Open the link to approve in Spenmate.",
            reverseRefund: "Refund reversals require web approval. Open the link to approve in Spenmate.",
            updatePrivacyMode: "Privacy Mode changes must be made in Spenmate Settings.",
            revokeMcpSession: "Session revocation must be done in Spenmate Settings → MCP.",
            updateProfile: "Profile changes must be made in Spenmate Settings.",
          };
          return awaitingApproval(
            ctx,
            confirmationId,
            reasons[pending.command_type] ?? "This action requires approval in Spenmate. Open the link to approve.",
          );
        }

        // All other types execute directly. The write-scoped session the user
        // created in Spenmate Settings is the authorization.
        const result = await confirmMcpPendingCommand(ctx, confirmationId);
        if (!result.ok) throw new McpToolError("DOMAIN_ERROR", result.error.message);
        return { executed: true, status: "confirmed", confirmationId, result: result.result };
      }),
  );

  server.registerTool(
    "getActionStatus",
    {
      description:
        "Check whether a proposal has been approved and executed, is still waiting, was declined, failed or expired. " +
        "Use it after giving the user a web approval link, then read the affected record to report what was saved.",
      inputSchema: { confirmationId: z.string().uuid() },
    },
    async (rawInput: { confirmationId: string }) =>
      runScopedTool(ctx, "getActionStatus", "read", async () => {
        const row = await getProposal(ctx, rawInput.confirmationId);
        if (!row || row.source !== "mcp" || row.mcp_session_id !== ctx.mcpSessionId) {
          throw new McpToolError("NOT_FOUND", "That proposal wasn't found.");
        }
        const expired = row.status === "pending" && new Date(row.expires_at).getTime() <= Date.now();
        const failed = row.execution_result?.ok === false;
        const unknown = !failed && row.status === "confirmed" && isMcpActionCommandType(row.command_type) && row.execution_result?.ok !== true;
        const status = failed ? "failed" : unknown ? "outcome_unknown" : expired ? "expired" : row.status === "pending" ? "awaiting_user_approval" : row.status;
        return {
          confirmationId: row.id,
          status,
          executed: status === "confirmed",
          expiresAt: row.expires_at,
          ...(failed ? { message: row.execution_result?.message ?? "That action couldn't be completed." } : {}),
          ...(unknown ? { message: "Approved, but no result is recorded yet. Check again shortly, and read the record before proposing it again." } : {}),
        };
      }),
  );
}
