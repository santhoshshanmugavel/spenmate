import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  cancelMcpPendingCommand,
  confirmMcpPendingCommand,
  describeProposalPayload,
  getProposal,
  isMcpActionCommandType,
  type McpAuthContext,
} from "@spencare/domain-application";
import { approvalLinks, isPrivacyModeEnabled, runScopedTool } from "./helpers.js";
import { McpToolError } from "../errors.js";

/**
 * Consent gate for in-chat execution.
 *
 * A tool call is chosen by the model, so neither calling `confirmMcpAction`,
 * nor any argument to it, nor a "yes" typed in the conversation is proof that
 * the user approved anything. The only in-chat answer accepted is MCP
 * elicitation: the server asks the CLIENT to put a prompt in front of the user,
 * and the answer travels back outside the model's tool arguments.
 *
 * Security model:
 * - For stateful transports (stdio, Claude Desktop): `getClientCapabilities()`
 *   returns the capabilities negotiated at initialization. If the client
 *   advertises `elicitation.form`, the server sends an elicitation request and
 *   awaits the user's answer before executing. The client asserts the user
 *   approved; we trust that assertion for clients that negotiate the capability.
 * - For the stateless remote HTTP transport (ChatGPT, Claude.ai): each HTTP
 *   request creates a fresh server; `getClientCapabilities()` returns undefined.
 *   `canElicit` is always false, and every write returns `awaitingApproval`
 *   with a web link. This is not a fallback — it is the documented behavior
 *   for those clients.
 *
 * WEB_ONLY_COMMAND_TYPES are always directed to the web page regardless of
 * elicitation support, because they touch security, privacy, or account
 * settings where the full Spenmate UI context is required.
 */

/** Command types always requiring web approval regardless of elicitation. */
const WEB_ONLY_COMMAND_TYPES = new Set([
  "transfer",
  "reverseRefund",
  "updateProfile",
  "updatePrivacyMode",
  "revokeMcpSession",
  "createBudget",
  "updateBudget",
  "deleteBudget",
  "deleteBudgetAndUpcoming",
]);

const ELICITATION_TIMEOUT_MS = 5 * 60 * 1000;

interface StoredPreview {
  summary?: unknown;
  fields?: { label?: unknown; value?: unknown }[];
}

function approvalMessage(preview: StoredPreview, details: { label: string; value: string }[]): string {
  const line = (field: { label?: unknown; value?: unknown }) => `${String(field.label)}: ${String(field.value)}`;
  return [
    "Approve this change in Spenmate?",
    "",
    String(preview.summary ?? ""),
    "",
    ...(preview.fields ?? []).map(line),
    "",
    "Everything that will be saved:",
    ...details.map(line),
  ].join("\n");
}

function awaitingApproval(ctx: McpAuthContext, confirmationId: string) {
  return {
    executed: false,
    status: "awaiting_user_approval",
    message:
      "Nothing has been changed. This client does not support in-chat authorization for this action. " +
      "Give the user the approval link so they can approve it in Spenmate, then call getActionStatus to confirm.",
    confirmationId,
    ...approvalLinks(ctx, confirmationId),
  };
}

/**
 * Options passed to registerConsentTools. Currently empty; the elicitation
 * capability is detected automatically from the negotiated client capabilities
 * (`server.server.getClientCapabilities()?.elicitation?.form`). Keep the
 * interface in place so call sites don't need to change if options are added.
 */
export interface ConsentOptions {}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function registerConsentTools(server: McpServer, ctx: McpAuthContext, _options: ConsentOptions = {}): void {
  server.registerTool(
    "confirmMcpAction",
    {
      description:
        "Ask for the user's approval of a pending proposal from a propose* tool. " +
        "On clients that support MCP elicitation (e.g. Claude Desktop), the exact action is shown to the user in the conversation and runs only when they approve. " +
        "On clients without elicitation support (e.g. most remote connections), NOTHING is executed and an approval link is returned. " +
        "Only report success when the result has executed: true.",
      inputSchema: { confirmationId: z.string().uuid() },
    },
    async (rawInput: { confirmationId: string }, extra) =>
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

        // Registry actions (mcpAction:*) execute via executeMcpAction which uses
        // ctx.supabase = serviceRoleSupabase (bypasses RLS). They must run only
        // through the web approval flow where ctx.supabase is the user's own
        // RLS-scoped client. Every other type goes through confirm_mcp_command_service
        // which explicitly sets request.jwt.claim.sub and enforces a SQL-level
        // user filter, so elicitation is safe for those.
        const webOnly = isMcpActionCommandType(pending.command_type) || WEB_ONLY_COMMAND_TYPES.has(pending.command_type);
        // Auto-detect: if the client negotiated elicitation capability, use it.
        // The stateless remote transport never completes initialization within a
        // request, so getClientCapabilities() returns undefined there.
        const canElicit = Boolean(server.server.getClientCapabilities()?.elicitation?.form);
        // Under Privacy Mode the stored amounts are masked, so a prompt could
        // not show the user what they would be approving.
        if (webOnly || !canElicit || (await isPrivacyModeEnabled(ctx))) return awaitingApproval(ctx, confirmationId);

        let answer;
        try {
          // If the full list of values can't be built, there is no prompt.
          const details = await describeProposalPayload(ctx, pending.command_type, pending.payload);
          answer = await server.server.elicitInput(
            {
              mode: "form",
              message: approvalMessage(pending.preview as StoredPreview, details),
              requestedSchema: {
                type: "object",
                properties: {
                  approve: { type: "boolean", title: "Approve", description: "Approve exactly what is shown above." },
                },
                required: ["approve"],
              },
            },
            { timeout: ELICITATION_TIMEOUT_MS, relatedRequestId: extra?.requestId },
          );
        } catch {
          return awaitingApproval(ctx, confirmationId);
        }

        // Dismissing the prompt is not a decision: the proposal stays pending.
        if (answer.action === "cancel") return awaitingApproval(ctx, confirmationId);
        if (answer.action !== "accept" || answer.content?.approve !== true) {
          await cancelMcpPendingCommand(ctx, confirmationId);
          return { executed: false, status: "declined", message: "The user declined. Nothing was changed.", confirmationId };
        }

        // The database re-checks the session (live, write scope, same session),
        // and executes the stored payload at most once.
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
        "Use it after giving the user an approval link, then read the affected record to report what was saved.",
      inputSchema: { confirmationId: z.string().uuid() },
    },
    async (rawInput: { confirmationId: string }) =>
      runScopedTool(ctx, "getActionStatus", "read", async () => {
        const row = await getProposal(ctx, rawInput.confirmationId);
        if (!row || row.source !== "mcp") throw new McpToolError("NOT_FOUND", "That proposal wasn't found.");
        const expired = row.status === "pending" && new Date(row.expires_at).getTime() <= Date.now();
        const failed = row.execution_result?.ok === false;
        // A registry action is marked confirmed just before it runs, so only a
        // recorded success proves it did. The database-run types are atomic.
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
