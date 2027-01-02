import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  currentBudgetPeriodStart,
  getSmartSaveSettings,
  listBillDefinitionsForMcp,
  listBillPredictions,
  listBudgets,
  listCategories,
  listGoals,
  listNotificationPreferencesQuery,
  listNotificationsQuery,
  listUpcoming,
  type McpAuthContext,
} from "@spencare/domain-application";
import { runScopedTool } from "../helpers.js";

/**
 * Reads that supply the ids used by the goal, bill, commitment, budget, Smart
 * Save and notification actions. Output keys stick to names the provider
 * policy declares, so ids stay readable with Privacy Mode on while anything
 * undeclared (amounts included) is masked by the envelope.
 */
export function registerPlanningPreferenceReadTools(server: McpServer, ctx: McpAuthContext): void {
  server.registerTool(
    "listBudgets",
    {
      description: "List budgets with their ids for one month (periodStart = first day of the month, default current month).",
      inputSchema: { periodStart: z.string().regex(/^\d{4}-\d{2}-01$/).optional() },
    },
    async (rawInput: { periodStart?: string }) =>
      runScopedTool(ctx, "listBudgets", "read", async () => {
        const periodStart = rawInput?.periodStart ?? currentBudgetPeriodStart();
        const [budgets, categories] = await Promise.all([listBudgets(ctx, { periodStart }), listCategories(ctx)]);
        const names = new Map(categories.map((c) => [c.id, c.name]));
        return {
          budgets: budgets.map((b) => ({
            id: b.id,
            categoryId: b.category_id,
            categoryName: names.get(b.category_id) ?? "Category",
            periodStart: b.period_start,
            limitMinor: b.amount_minor,
            type: b.is_recurring ? "recurring" : "single_month",
          })),
        };
      }),
  );

  server.registerTool(
    "listArchivedGoals",
    { description: "List archived savings goals with their ids.", inputSchema: {} },
    async () =>
      runScopedTool(ctx, "listArchivedGoals", "read", async () => {
        const goals = await listGoals(ctx, { includeArchived: true });
        return {
          goals: goals
            .filter((g) => g.status === "archived")
            .map((g) => ({ id: g.id, name: g.name, status: g.status, targetMinor: g.target_amount_minor, savedAmountMinor: g.saved_amount_minor })),
        };
      }),
  );

  server.registerTool(
    "listBillDefinitions",
    {
      description:
        "List recurring bills (including deleted ones) and their payments. In 'bills', id is the billId. In 'payments', id is the predictionId.",
      inputSchema: {},
    },
    async () =>
      runScopedTool(ctx, "listBillDefinitions", "read", async () => {
        const [definitions, predictions] = await Promise.all([listBillDefinitionsForMcp(ctx), listBillPredictions(ctx)]);
        return {
          bills: definitions.map((d) => ({
            id: d.id,
            merchant: d.merchant_pattern,
            frequency: d.recurrence_interval,
            status: d.deleted_at ? "deleted" : "active",
            expectedAmountMinor: d.expected_amount_minor,
          })),
          payments: predictions.map((p) => ({
            id: p.id,
            billId: p.bill_definition_id,
            merchant: p.bill_definitions.merchant_pattern,
            status: p.status,
            expectedDate: p.expected_date,
            expectedAmountMinor: p.expected_amount_minor,
            transactionId: p.matched_transaction_id,
          })),
        };
      }),
  );

  server.registerTool(
    "listCommitmentOccurrences",
    {
      description:
        "List unpaid commitment payments (including overdue ones), earliest first. id is the occurrenceId; accountId and categoryId are the commitment's defaults.",
      inputSchema: { limit: z.number().int().min(1).max(100).optional() },
    },
    async (rawInput: { limit?: number }) =>
      runScopedTool(ctx, "listCommitmentOccurrences", "read", async () => {
        const occurrences = await listUpcoming(ctx, { limit: rawInput?.limit ?? 50 });
        return {
          items: occurrences.filter((o) => !o.planned_commitments.deleted_at).map((o) => ({
            id: o.id,
            name: o.planned_commitments.name,
            status: o.status,
            dueDate: o.due_date,
            amountMinor: o.amount_minor,
            accountId: o.planned_commitments.payment_account_id,
            categoryId: o.planned_commitments.category_id,
          })),
        };
      }),
  );

  server.registerTool(
    "getSmartSaveStatus",
    { description: "Get Smart Save settings per currency: on or paused, minimum expense, tiers and selected account ids.", inputSchema: {} },
    async () =>
      runScopedTool(ctx, "getSmartSaveStatus", "read", async () => {
        const configs = await getSmartSaveSettings(ctx);
        return {
          items: configs.map((c) => ({
            currency: c.currency,
            status: c.is_enabled ? "enabled" : "paused",
            exclusionThresholdMinor: c.exclusion_threshold_minor,
            tiers: c.tiers,
            accounts: c.accountIds.map((accountId) => ({ accountId })),
          })),
        };
      }),
  );

  server.registerTool(
    "listNotifications",
    {
      description: "List recent notifications with their ids, and the saved notification settings.",
      inputSchema: { unreadOnly: z.boolean().optional(), limit: z.number().int().min(1).max(100).optional() },
    },
    async (rawInput: { unreadOnly?: boolean; limit?: number }) =>
      runScopedTool(ctx, "listNotifications", "read", async (privacyMode) => {
        const [notifications, preferences] = await Promise.all([
          listNotificationsQuery(ctx, { unreadOnly: rawInput?.unreadOnly, limit: rawInput?.limit ?? 20 }),
          listNotificationPreferencesQuery(ctx),
        ]);
        return {
          items: notifications.map((n) => ({
            id: n.id,
            // Stored titles can contain figures written before Privacy Mode was turned on.
            ...(privacyMode ? {} : { title: n.title }),
            type: n.event_type,
            status: n.read_at ? "read" : "unread",
            createdAt: n.created_at,
          })),
          entries: preferences.map((p) => ({
            name: p.channel,
            type: p.event_type ?? "all",
            status: p.enabled ? "enabled" : "disabled",
          })),
        };
      }),
  );
}
