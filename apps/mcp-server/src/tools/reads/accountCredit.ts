import { z } from "zod";
import {
  batchListCardStatements,
  getCreditRelationshipAccounting,
  getTransaction,
  listAccounts,
  listCardPaymentSources,
  listCreditRelationships,
  listRefundsForTransaction,
  listRelationshipMembers,
  type McpAuthContext,
} from "@spencare/domain-application";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { runScopedTool } from "../helpers.js";

/**
 * Account and credit reads. Every query filters by ctx.userId. Privacy Mode
 * masking is applied by runScopedTool's provider-boundary serializer.
 */
export function registerAccountCreditReadTools(server: McpServer, ctx: McpAuthContext): void {
  const accountsById = async () => new Map((await listAccounts(ctx, { includeArchived: true })).map((a) => [a.id, a]));

  server.registerTool(
    "listCreditRelationships",
    {
      description:
        "List shared credit limit groups with their member cards, shared limit accounting and payment source (`accounts`, empty when none). The shared limit is counted once per group: never add it to member cards' limits, and never treat available credit as owned money. Supplies relationshipId.",
      inputSchema: {},
    },
    async () =>
      runScopedTool(ctx, "listCreditRelationships", "read", async () => {
        const [relationships, accounts] = await Promise.all([listCreditRelationships(ctx), accountsById()]);
        return Promise.all(
          relationships.map(async (rel) => {
            const [memberIds, accounting] = await Promise.all([
              listRelationshipMembers(ctx, rel.id),
              getCreditRelationshipAccounting(ctx, rel.id),
            ]);
            return {
              relationshipId: rel.id,
              name: rel.name,
              currency: rel.currency,
              creditLimitMinor: rel.creditLimitMinor,
              closed: Boolean(rel.closedAt),
              creditUsedMinor: accounting?.groupUsedMinor ?? null,
              creditAvailableMinor: accounting?.groupAvailableMinor ?? null,
              utilization: accounting?.groupUtilizationPercent ?? null,
              members: memberIds.map((id) => ({
                accountId: id,
                name: accounts.get(id)?.name ?? "Unknown card",
                cardDebtMinor: accounts.get(id)?.card_debt_minor ?? null,
              })),
              accounts: rel.paymentSourceAccountId
                ? [{ accountId: rel.paymentSourceAccountId, name: accounts.get(rel.paymentSourceAccountId)?.name ?? "Unknown account" }]
                : [],
            };
          }),
        );
      }),
  );

  server.registerTool(
    "listCardPaymentSources",
    {
      description:
        "List which bank or cash account each credit card's outstanding is reserved from in Safe-to-Spend. In each row accountId is the card (the creditCardAccountId for proposeRemoveCardPaymentSource) and `accounts` holds the account that pays it.",
      inputSchema: {},
    },
    async () =>
      runScopedTool(ctx, "listCardPaymentSources", "read", async () => {
        const [sources, accounts] = await Promise.all([listCardPaymentSources(ctx), accountsById()]);
        return sources.map((s) => ({
          id: s.id,
          accountId: s.credit_card_account_id,
          cardName: accounts.get(s.credit_card_account_id)?.name ?? "Unknown card",
          accounts: [{ accountId: s.payment_account_id, name: accounts.get(s.payment_account_id)?.name ?? "Unknown account" }],
        }));
      }),
  );

  server.registerTool(
    "listRefunds",
    {
      description:
        "List the refund and cancellation events recorded against one transaction (transactionId from searchTransactions). Supplies refundId for the refund tools. financialEffectApplied means money has already moved.",
      inputSchema: { transactionId: z.string().uuid() },
    },
    async (rawInput: { transactionId: string }) =>
      runScopedTool(ctx, "listRefunds", "read", async () => {
        const transaction = await getTransaction(ctx, rawInput.transactionId);
        if (!transaction) return null;
        const [result, accounts] = await Promise.all([listRefundsForTransaction(ctx, transaction.id), accountsById()]);
        return {
          transactionId: transaction.id,
          currency: transaction.currency,
          state: result.refundStatus,
          totalRefundedMinor: result.totalRefundedMinor,
          remainingRefundableMinor: result.remainingRefundableMinor,
          totalFeesMinor: result.totalFeesMinor,
          items: result.refunds.map((r) => ({
            id: r.id,
            type: r.event_type,
            status: r.status,
            amountMinor: r.amount_minor,
            accountId: r.account_id,
            accountName: accounts.get(r.account_id)?.name ?? "Unknown account",
            destination: r.destination_type,
            occurredAt: r.occurred_at,
            note: r.note,
            financialEffectApplied: r.financial_effect_applied,
            reversed: Boolean(r.reversed_at),
          })),
        };
      }),
  );

  server.registerTool(
    "listCreditCardObligations",
    {
      description:
        "List closed credit card statement obligations, newest first, for one card or all cards, including the issuer's minimum amount due. Each obligationId is used by proposeSetObligationMinimumDue.",
      inputSchema: { accountId: z.string().uuid().optional() },
    },
    async (rawInput: { accountId?: string }) =>
      runScopedTool(ctx, "listCreditCardObligations", "read", async () => {
        const accounts = await accountsById();
        const cards = [...accounts.values()].filter(
          (a) => a.type === "credit_card" && (!rawInput.accountId || a.id === rawInput.accountId),
        );
        const statements = await batchListCardStatements(ctx, cards.map((c) => c.id));
        return cards.map((card) => ({
          accountId: card.id,
          name: card.name,
          currency: card.currency,
          obligations: (statements.get(card.id) ?? []).map((s) => ({
            obligationId: s.id,
            date: s.statementDate,
            dueDate: s.dueDate,
            status: s.status,
            amountMinor: s.statementBalanceMinor,
            paidMinor: s.paidMinor,
            outstandingMinor: s.remainingMinor,
            minimumAmountDueMinor: s.minimumAmountDueMinor,
          })),
        }));
      }),
  );
}
