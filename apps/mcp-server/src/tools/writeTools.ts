import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { cancelCommandSchema, proposeTransferSchema } from "@spencare/validation";
import {
  cancelPendingCommand,
  describeAmountForProvider,
  listAccounts,
  proposeCommand,
  type McpAuthContext,
} from "@spencare/domain-application";
import { isPrivacyModeEnabled, runScopedTool } from "./helpers.js";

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
        "Cancel a previously-proposed action without confirming it. The proposal is discarded; nothing was ever mutated.",
      inputSchema: { confirmationId: z.string() },
    },
    async (rawInput: { confirmationId: string }) =>
      runScopedTool(ctx, "cancelPendingAction", "write", async () => {
        const input = cancelCommandSchema.parse(rawInput);
        await cancelPendingCommand(ctx, input.confirmationId);
        return { cancelled: true };
      }),
  );
}
