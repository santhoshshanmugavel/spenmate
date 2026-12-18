import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { cancelCommandSchema, proposeTransferSchema } from "@spencare/validation";
import {
  cancelMcpPendingCommand,
  describeAmountForProvider,
  listAccounts,
  proposeCommand,
  type McpAuthContext,
} from "@spencare/domain-application";
import { isPrivacyModeEnabled, runScopedTool } from "./helpers.js";
import { McpToolError } from "../errors.js";

/**
 * MCP write tools.
 *
 * Proposal scope is deliberately minimal: only `proposeTransfer` is exposed,
 * because it is the only proposal type with a verified, authenticated Spenmate
 * web confirmation lifecycle (/settings/mcp/approve -> approve_mcp_transfer ->
 * confirm_approved_mcp_transfer). Every other proposal type was removed because
 * MCP has no web review surface for it.
 *
 * MCP can never confirm or execute a proposal: no confirmation tool is
 * registered here, and confirmCommand rejects any caller carrying an MCP
 * session identity. `cancelPendingAction` only discards a proposal; it executes
 * nothing.
 */

async function accountName(ctx: McpAuthContext, accountId: string): Promise<string> {
  const accounts = await listAccounts(ctx);
  return accounts.find((a) => a.id === accountId)?.name ?? "the selected account";
}

export function registerWriteTools(server: McpServer, ctx: McpAuthContext): void {
  server.registerTool(
    "proposeTransfer",
    {
      description:
        "Propose a transfer without moving money. The user must review and approve the exact transfer in Spenmate at the returned approvalPath; approving it in Spenmate records the transfer. occurredAt may be a full ISO timestamp or YYYY-MM-DD.",
      inputSchema: proposeTransferSchema.shape,
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeTransfer", "write", async () => {
        const input = proposeTransferSchema.parse(rawInput);
        const privacyModeEnabled = await isPrivacyModeEnabled(ctx);
        const [fromName, toName] = await Promise.all([
          accountName(ctx, input.fromAccountId),
          accountName(ctx, input.toAccountId),
        ]);
        const amountText = describeAmountForProvider(input.amountMinor, "INR", privacyModeEnabled);
        const proposal = await proposeCommand(ctx, "mcp", "transfer", input, {
          summary: `Transfer ${amountText} from ${fromName} to ${toName}.`,
          fields: [
            { label: "From", value: fromName },
            { label: "To", value: toName },
            { label: "Amount", value: amountText },
            { label: "Date", value: input.occurredAt },
          ],
        });
        return {
          ...proposal,
          approvalPath: `/settings/mcp/approve?confirmation=${encodeURIComponent(proposal.confirmationId)}&session=${encodeURIComponent(ctx.mcpSessionId)}`,
        };
      }),
  );

  server.registerTool(
    "cancelPendingAction",
    {
      description:
        "Cancel a proposal that this MCP integration created, without confirming it. Nothing is ever mutated. Proposals created in Spensa web cannot be cancelled here.",
      inputSchema: cancelCommandSchema.shape,
    },
    async (rawInput: { confirmationId: string }) =>
      runScopedTool(ctx, "cancelPendingAction", "write", async () => {
        const input = cancelCommandSchema.parse(rawInput);
        const cancelled = await cancelMcpPendingCommand(ctx, input.confirmationId);
        if (!cancelled) {
          throw new McpToolError(
            "NOT_FOUND",
            "That proposal was not found, was not created by MCP, or is no longer pending.",
          );
        }
        return { cancelled: true };
      }),
  );
}
