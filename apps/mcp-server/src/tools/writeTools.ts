import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  proposeAddExpenseSchema,
  proposeAddItemizedExpenseSchema,
  proposeAddIncomeSchema,
  proposeGoalContributionSchema,
  proposeMarkBillPaidSchema,
  proposeRecommendedBudgetSchema,
  proposeCreateGoalSchema,
  proposeUpdateTransactionSchema,
  updateItemizedTransactionSchema,
  proposeDeleteTransactionSchema,
  proposeTransferSchema,
  proposeCreateAccountSchema,
  proposeUpdateAccountSchema,
  proposeArchiveAccountSchema,
  proposeCreateBillSchema,
  proposeUpdateBillSchema,
  proposeCreateCategorySchema,
  proposeUpdateCategorySchema,
  proposeDeleteCategorySchema,
  proposeUpdateGoalSchema,
  proposeArchiveGoalSchema,
  proposeWithdrawContributionSchema,
  proposeUpdateProfileSchema,
  proposeUpdatePrivacyModeSchema,
  proposeRevokeMcpSessionSchema,
  createGoalContributionPlanSchema,
  updateGoalContributionPlanSchema,
  proposeCreateCommitmentSchema,
  proposeUpdateCommitmentSchema,
  proposeReserveCommitmentSchema,
  proposeSkipCommitmentOccurrenceSchema,
  proposeMarkCommitmentPaidSchema,
  proposePauseCommitmentSchema,
  proposeResumeCommitmentSchema,
  proposeDeleteCommitmentSchema,
  cancelCommandSchema,
  previewBulkTransactionsSchema,
  proposeBulkTransactionsSchema,
  updateBulkTransactionSchema,
  createFinancialPlanSchema,
  updateFinancialPlanSchema,
  setPlanBudgetSchema,
  transitionPlanStatusSchema,
  createPlanItemSchema,
  updatePlanItemSchema,
  transitionPlanItemStatusSchema,
  setTransactionPlanSchema,
  createBudgetSchema,
  updateBudgetSchema,
} from "@spencare/validation";
import {
  listAccounts,
  listCategories,
  listGoals,
  listBillPredictions,
  listMcpSessions,
  getTransaction,
  getTransactionItems,
  getAccount,
  getGoal,
  listBudgets,
  completeGoal,
  deleteGoal,
  deleteBill,
  createVehicle,
  updateVehicle,
  deleteVehicle,
  createFuelEntry,
  updateFuelEntry,
  deleteFuelEntry,
  createVehicleExpense,
  deleteVehicleExpense,
  createMaintenanceRecord,
  deleteMaintenanceRecord,
  type CreateVehicleInput,

  proposeCommand,
  confirmMcpPendingCommand,
  cancelMcpPendingCommand,
  previewBulkTransactions,
  proposeBulkTransactions,
  getBulkTransactionStatus,
  listPendingActions,
  getPendingAction,
  cancelBulkTransactionProposal,
  updateBulkTransactionProposal,
  describeAmountForProvider,
  getGoalContributionPlanById,
  calculateNextOccurrence,
  predictNextOccurrence,
  FREQUENCY_LABELS,
  listCommitments,
  getPlan,
  type McpAuthContext,
  type ProposalPreviewField,
} from "@spencare/domain-application";
import { runScopedTool, isPrivacyModeEnabled } from "./helpers.js";
import { McpToolError } from "../errors.js";

/**
 * Write tools. Primary in-chat write flow:
 *   1. Call a propose* tool → returns confirmationId + preview + approvalPath.
 *   2. Present the preview to the user for review.
 *   3. When the user confirms, call confirmMcpAction(confirmationId).
 *   4. Report the persisted result.
 *
 * approvalPath is a fallback for clients or users that prefer the web page.
 * Do NOT report success or say a transaction was created before confirmMcpAction
 * returns. Budget mutations require web approval; transfers use the transfer
 * approval path. Natural-language "yes" is not authorization by itself —
 * it is the trigger to call confirmMcpAction.
 */

async function accountName(ctx: McpAuthContext, accountId: string): Promise<string> {
  const accounts = await listAccounts(ctx);
  return accounts.find((a) => a.id === accountId)?.name ?? "the selected account";
}

async function categoryName(ctx: McpAuthContext, categoryId: string): Promise<string> {
  const categories = await listCategories(ctx);
  return categories.find((c) => c.id === categoryId)?.name ?? "the selected category";
}

async function goalName(ctx: McpAuthContext, goalId: string): Promise<string> {
  const goals = await listGoals(ctx);
  return goals.find((g) => g.id === goalId)?.name ?? "the selected goal";
}

async function planName(ctx: McpAuthContext, planId: string): Promise<string> {
  const plan = await getPlan(ctx, planId);
  return plan?.name ?? "the selected Plan";
}

async function commitmentName(ctx: McpAuthContext, commitmentId: string): Promise<string> {
  const commitments = await listCommitments(ctx);
  return commitments.find((c) => c.id === commitmentId)?.name ?? "the selected commitment";
}

function buildExpenseIncomePreview(kind: "expense" | "income", accName: string, catName: string, amountMinor: number, occurredAt: string, privacyModeEnabled: boolean): { summary: string; fields: ProposalPreviewField[] } {
  const amountText = describeAmountForProvider(amountMinor, "INR", privacyModeEnabled);
  return {
    summary: `Record a ${amountText} ${kind} on ${accName}, category ${catName}.`,
    fields: [
      { label: "Type", value: kind === "expense" ? "Expense" : "Income" },
      { label: "Account", value: accName },
      { label: "Category", value: catName },
      { label: "Amount", value: amountText },
      { label: "Date & time", value: occurredAt },
    ],
  };
}

export function registerWriteTools(server: McpServer, ctx: McpAuthContext): void {
  // ── Existing 6 propose tools + confirm + cancel (Phase 18, UNCHANGED) ─

  server.registerTool(
    "proposeAddExpense",
    { description: "Stage a new expense for review. Returns confirmationId + preview. Present the preview to the user; when they confirm, call confirmMcpAction(confirmationId) — that records the transaction. The approvalPath is a fallback web URL. Do not say the transaction was created before confirmMcpAction returns. occurredAt: full ISO 8601 with timezone when time is given (e.g. '2026-09-12T20:20:00+05:30'), YYYY-MM-DD when only a date was mentioned.", inputSchema: proposeAddExpenseSchema.shape },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeAddExpense", "write", async () => {
        const input = proposeAddExpenseSchema.parse(rawInput);
        const privacyModeEnabled = await isPrivacyModeEnabled(ctx);
        const [accName, catName] = await Promise.all([accountName(ctx, input.accountId), categoryName(ctx, input.categoryId)]);
        const preview = buildExpenseIncomePreview("expense", accName, catName, input.amountMinor, input.occurredAt, privacyModeEnabled);
        return proposeCommand(ctx, "mcp", "createTransaction", { ...input, type: "expense" }, preview);
      }),
  );

  server.registerTool(
    "proposeAddItemizedExpense",
    {
      description:
        "Stage ONE itemized expense with multiple products. Each item needs name, amountMinor, categoryId; item amounts must sum to amountMinor. Returns confirmationId + itemized preview. Present the preview to the user; when they confirm, call confirmMcpAction(confirmationId) to record the transaction. Nothing changes before that.",
      inputSchema: proposeAddItemizedExpenseSchema.shape,
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeAddItemizedExpense", "write", async () => {
        const input = proposeAddItemizedExpenseSchema.parse(rawInput);
        const [accounts, categories, privacyModeEnabled] = await Promise.all([
          listAccounts(ctx),
          listCategories(ctx),
          isPrivacyModeEnabled(ctx),
        ]);
        const account = accounts.find((candidate) => candidate.id === input.accountId);
        if (!account) throw new Error("The selected account is unavailable.");
        const categoryNameById = new Map(categories.map((category) => [category.id, category.name]));
        if (input.items.some((item) => !categoryNameById.has(item.categoryId))) {
          throw new Error("Choose an available category for every item.");
        }
        const amountText = describeAmountForProvider(input.amountMinor, account.currency, privacyModeEnabled);
        const itemFields: ProposalPreviewField[] = input.items.map((item, index) => ({
          label: `${index + 1}. ${item.name}${item.brand ? ` · ${item.brand}` : ""}`,
          value: `${describeAmountForProvider(item.amountMinor, account.currency, privacyModeEnabled)} · ${categoryNameById.get(item.categoryId)}`,
        }));
        return proposeCommand(ctx, "mcp", "createItemizedTransaction", {
          ...input,
          type: "expense",
        }, {
          summary: `Record one ${amountText} purchase from ${input.merchant ?? "the selected merchant"} with ${input.items.length} categorized items.`,
          fields: [
            { label: "Account", value: account.name },
            { label: "Merchant", value: input.merchant ?? "Not specified" },
            ...itemFields,
            { label: "Total", value: amountText },
            { label: "Date", value: input.occurredAt },
          ],
        });
      }),
  );

  server.registerTool(
    "proposeAddIncome",
    { description: "Propose recording new income. This does NOT create the transaction -- it only creates a pending proposal (status:\"pending\") and returns an approvalPath where the user approves it in Spenmate; nothing is recorded before that. occurredAt: use a full ISO 8601 timestamp with timezone offset when the user gives a specific time, e.g. '2026-09-12T20:20:00+05:30' for 8:20 PM IST. Use YYYY-MM-DD date-only when no time was mentioned.", inputSchema: proposeAddIncomeSchema.shape },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeAddIncome", "write", async () => {
        const input = proposeAddIncomeSchema.parse(rawInput);
        const privacyModeEnabled = await isPrivacyModeEnabled(ctx);
        const [accName, catName] = await Promise.all([accountName(ctx, input.accountId), categoryName(ctx, input.categoryId)]);
        const preview = buildExpenseIncomePreview("income", accName, catName, input.amountMinor, input.occurredAt, privacyModeEnabled);
        return proposeCommand(ctx, "mcp", "createTransaction", { ...input, type: "income" }, preview);
      }),
  );

  server.registerTool(
    "proposeGoalContribution",
    { description: "Propose contributing money toward a savings goal. This does NOT move any money -- it only creates a proposal; the user must approve it in Spenmate (MCP cannot confirm).", inputSchema: proposeGoalContributionSchema.shape },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeGoalContribution", "write", async () => {
        const input = proposeGoalContributionSchema.parse(rawInput);
        const privacyModeEnabled = await isPrivacyModeEnabled(ctx);
        const [gName, accName] = await Promise.all([goalName(ctx, input.goalId), accountName(ctx, input.accountId)]);
        const amountText = describeAmountForProvider(input.amountMinor, "INR", privacyModeEnabled);
        return proposeCommand(ctx, "mcp", "addContribution", input, {
          summary: `Contribute ${amountText} from ${accName} toward "${gName}".`,
          fields: [
            { label: "Goal", value: gName },
            { label: "From account", value: accName },
            { label: "Amount", value: amountText },
          ],
        });
      }),
  );

  server.registerTool(
    "proposeMarkBillPaid",
    { description: "Propose marking a predicted bill as paid, linking it to a real transaction. This does NOT create the transaction -- it only creates a proposal; the user must approve it in Spenmate (MCP cannot confirm).", inputSchema: proposeMarkBillPaidSchema.shape },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeMarkBillPaid", "write", async () => {
        const input = proposeMarkBillPaidSchema.parse(rawInput);
        const privacyModeEnabled = await isPrivacyModeEnabled(ctx);
        const [accName, catName, predictions] = await Promise.all([accountName(ctx, input.accountId), categoryName(ctx, input.categoryId), listBillPredictions(ctx)]);
        const merchant = predictions.find((p) => p.id === input.predictionId)?.bill_definitions.merchant_pattern ?? "this bill";
        const amountText = describeAmountForProvider(input.amountMinor, "INR", privacyModeEnabled);
        return proposeCommand(ctx, "mcp", "markBillPaid", input, {
          summary: `Mark "${merchant}" as paid: ${amountText} from ${accName}, category ${catName}.`,
          fields: [
            { label: "Bill", value: merchant },
            { label: "Account", value: accName },
            { label: "Category", value: catName },
            { label: "Amount", value: amountText },
          ],
        });
      }),
  );

  server.registerTool(
    "proposeRecommendedBudget",
    {
      description:
        "Stage a recommended budget for an existing category using your spending history. Returns confirmationId + preview. Present the recommended amount to the user; when they confirm, call confirmMcpAction(confirmationId). Use getBudgetRecommendations first to get category IDs and recommended amounts.",
      inputSchema: proposeRecommendedBudgetSchema.shape,
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeRecommendedBudget", "write", async () => {
        const input = proposeRecommendedBudgetSchema.parse(rawInput);
        const privacyModeEnabled = await isPrivacyModeEnabled(ctx);
        const [catName, recommendations] = await Promise.all([
          categoryName(ctx, input.categoryId),
          listBudgets(ctx),
        ]);
        return proposeCommand(ctx, "mcp", "createBudget", {
          categoryId: input.categoryId,
          periodStart: input.periodStart ?? "monthly",
          amountMinor: recommendations.find((b: { category_id: string }) => b.category_id === input.categoryId)?.amount_minor ?? 0,
          applyToUpcoming: true,
        }, {
          summary: `Create a budget for ${catName}.`,
          fields: [
            { label: "Category", value: catName },
            { label: "Period", value: input.periodStart ?? "monthly" },
          ],
        });
      }),
  );

  server.registerTool(
    "proposeCreateGoal",
    { description: "Propose creating a new savings goal. This does NOT create the goal -- it only creates a proposal; the user must approve it in Spenmate (MCP cannot confirm).", inputSchema: proposeCreateGoalSchema.shape },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeCreateGoal", "write", async () => {
        const input = proposeCreateGoalSchema.parse(rawInput);
        const privacyModeEnabled = await isPrivacyModeEnabled(ctx);
        const accName = await accountName(ctx, input.fundingAccountId);
        const amountText = describeAmountForProvider(input.targetAmountMinor, "INR", privacyModeEnabled);
        return proposeCommand(ctx, "mcp", "createGoal", input, {
          summary: `Create a new goal "${input.name}" with a target of ${amountText}, funded from ${accName}.`,
          fields: [
            { label: "Goal", value: input.name },
            { label: "Target", value: amountText },
            { label: "Funding account", value: accName },
          ],
        });
      }),
  );

  // ── Phase 6: 21 new propose tools ─────────────────────────────────────

  server.registerTool(
    "proposeUpdateTransaction",
    {
      description:
        "Propose editing an existing income or expense transaction, including multi-item purchases. Returns a pending proposal (status:\"pending\") with an approvalPath where the user approves it in Spenmate; nothing changes before that. For an itemized purchase, omit items to preserve all products; when supplying items, provide the complete replacement list with existing item IDs retained. Item amounts must sum to the total. PATCH semantics: only supply the fields you want to change — everything else is preserved from the existing transaction. Only transactionId is required. Transfers cannot be edited; delete and recreate them. occurredAt: use a full ISO 8601 timestamp with timezone offset to preserve time-of-day, e.g. '2026-09-12T20:20:00+05:30'. Never default to the current time; omit occurredAt entirely if the user did not mention a new time.",
      inputSchema: proposeUpdateTransactionSchema.shape,
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeUpdateTransaction", "write", async () => {
        const input = proposeUpdateTransactionSchema.parse(rawInput);
        const privacyModeEnabled = await isPrivacyModeEnabled(ctx);

        // Load existing transaction to fill in fields the AI did not provide.
        const txn = await getTransaction(ctx, input.transactionId);
        if (!txn) throw new Error(`Transaction ${input.transactionId} not found.`);

        if (txn.is_itemized) {
          const currentItems = await getTransactionItems(ctx, txn.id);
          const mergedItems = input.items ?? currentItems.map((item) => ({
            id: item.id,
            name: item.item_name,
            brand: item.brand ?? undefined,
            amountMinor: item.amount_minor,
            categoryId: item.category_id,
          }));
          const merged = updateItemizedTransactionSchema.parse({
            accountId: input.accountId ?? txn.account_id,
            amountMinor: input.amountMinor ?? mergedItems.reduce((sum, item) => sum + item.amountMinor, 0),
            itemName: input.itemName !== undefined ? input.itemName : (txn.item_name ?? undefined),
            merchant: input.merchant !== undefined ? input.merchant : (txn.merchant ?? undefined),
            description: input.description !== undefined ? input.description : (txn.description ?? undefined),
            occurredAt: input.occurredAt ?? txn.occurred_at,
            items: mergedItems,
          });
          const account = await accountName(ctx, merged.accountId);
          const categories = await listCategories(ctx);
          const categoryNames = new Map(categories.map((category) => [category.id, category.name]));
          const amountText = describeAmountForProvider(merged.amountMinor, txn.currency, privacyModeEnabled);
          const label = txn.merchant ?? txn.item_name ?? txn.id;
          return proposeCommand(ctx, "mcp", "updateTransaction", {
            transactionId: input.transactionId,
            ...merged,
          }, {
            summary: `Update itemized purchase "${label}": ${amountText}, ${merged.items.length} items.`,
            fields: [
              { label: "Purchase", value: label },
              { label: "Account", value: account },
              ...merged.items.map((item, index) => ({
                label: `${index + 1}. ${item.name}${item.brand ? ` · ${item.brand}` : ""}`,
                value: `${describeAmountForProvider(item.amountMinor, txn.currency, privacyModeEnabled)} · ${categoryNames.get(item.categoryId) ?? "Category"}`,
              })),
              { label: "Total", value: amountText },
              { label: "Date & time", value: merged.occurredAt },
            ],
          });
        }

        // Merge: AI-supplied fields win; existing transaction fields are the fallback.
        // account_id / category_id / amount_minor / occurred_at are never null on a
        // valid transaction row, so the non-null cast is safe.
        const mergedAccountId = (input.accountId ?? txn.account_id) as string;
        const mergedCategoryId = (input.categoryId ?? txn.category_id) as string;
        const mergedAmountMinor = (input.amountMinor ?? txn.amount_minor) as number;
        const mergedOccurredAt = (input.occurredAt ?? txn.occurred_at) as string;
        const mergedItemName = input.itemName !== undefined ? input.itemName : (txn.item_name ?? undefined);
        const mergedMerchant = input.merchant !== undefined ? input.merchant : (txn.merchant ?? undefined);
        const mergedDescription = input.description !== undefined ? input.description : (txn.description ?? undefined);

        const merged = {
          transactionId: input.transactionId,
          accountId: mergedAccountId,
          categoryId: mergedCategoryId,
          amountMinor: mergedAmountMinor,
          occurredAt: mergedOccurredAt,
          itemName: mergedItemName,
          merchant: mergedMerchant,
          description: mergedDescription,
        };

        const [accName, catName] = await Promise.all([accountName(ctx, mergedAccountId), categoryName(ctx, mergedCategoryId)]);
        const amountText = describeAmountForProvider(mergedAmountMinor, "INR", privacyModeEnabled);
        const label = txn.item_name ?? txn.merchant ?? txn.id;
        return proposeCommand(ctx, "mcp", "updateTransaction", merged, {
          summary: `Update transaction "${label}": ${amountText} on ${accName}, category ${catName}.`,
          fields: [
            { label: "Transaction", value: label },
            { label: "Account", value: accName },
            { label: "Category", value: catName },
            { label: "Amount", value: amountText },
            { label: "Date & time", value: mergedOccurredAt },
          ],
        });
      }),
  );

  server.registerTool(
    "proposeDeleteTransaction",
    {
      description: "Propose soft-deleting a transaction. Does NOT delete it -- returns a pending proposal (status:\"pending\") with an approvalPath where the user approves it in Spenmate; nothing changes before that.",
      inputSchema: proposeDeleteTransactionSchema.shape,
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeDeleteTransaction", "write", async () => {
        const input = proposeDeleteTransactionSchema.parse(rawInput);
        const txn = await getTransaction(ctx, input.transactionId);
        if (txn?.refund_event_id) {
          return proposeCommand(ctx, "mcp", "reverseRefund", {
            refundId: txn.refund_event_id,
            note: "Refund reversal requested from transaction history",
          }, {
            summary: `Reverse refund for "${txn.merchant ?? txn.item_name ?? txn.id}".`,
            fields: [
              { label: "Purchase", value: txn.merchant ?? txn.item_name ?? txn.id },
              { label: "Action", value: "Reverse linked refund and restore the prior account/statement balance" },
              { label: "Date", value: txn.occurred_at },
            ],
          });
        }
        return proposeCommand(ctx, "mcp", "deleteTransaction", input, {
          summary: `Delete transaction ${txn ? `"${txn.item_name ?? txn.merchant ?? txn.id}"` : input.transactionId}.`,
          fields: [{ label: "Transaction", value: txn?.item_name ?? txn?.merchant ?? input.transactionId }],
        });
      }),
  );

  server.registerTool(
    "proposeTransfer",
    {
      description: "Propose a transfer without moving money. The user must review and approve the exact transfer in Spenmate at the returned approvalPath (the dedicated MCP transfer approval page); only the authenticated user can approve it in Spenmate, and MCP cannot confirm it. occurredAt may be a full ISO timestamp or YYYY-MM-DD.",
      inputSchema: proposeTransferSchema.shape,
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeTransfer", "write", async () => {
        const input = proposeTransferSchema.parse(rawInput);
        const privacyModeEnabled = await isPrivacyModeEnabled(ctx);
        const [fromName, toName] = await Promise.all([accountName(ctx, input.fromAccountId), accountName(ctx, input.toAccountId)]);
        const amountText = describeAmountForProvider(input.amountMinor, "INR", privacyModeEnabled);
        return proposeCommand(ctx, "mcp", "transfer", input, {
          summary: `Transfer ${amountText} from ${fromName} to ${toName}.`,
          fields: [
            { label: "From", value: fromName },
            { label: "To", value: toName },
            { label: "Amount", value: amountText },
            { label: "Date", value: input.occurredAt },
          ],
        });
      }),
  );

  server.registerTool(
    "proposeCreateAccount",
    {
      description: "Propose creating a new account (bank, cash, credit card, or investment). Bank and credit card accounts also require institution and a 4-digit identifying suffix (last4). Does NOT create the account -- creates a proposal; the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: proposeCreateAccountSchema.shape,
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeCreateAccount", "write", async () => {
        const input = proposeCreateAccountSchema.parse(rawInput);
        const fields: ProposalPreviewField[] = [
          { label: "Name", value: input.name },
          { label: "Type", value: input.type },
          { label: "Currency", value: input.currency },
        ];
        if ((input.type === "bank" || input.type === "credit_card") && input.institution && input.last4) {
          fields.push({ label: "Institution", value: input.institution });
          fields.push({ label: "Last 4 digits", value: input.last4 });
        }
        if (input.type === "credit_card" && input.cardNetwork) {
          fields.push({ label: "Card network", value: input.cardNetwork });
        }
        return proposeCommand(ctx, "mcp", "createAccount", input, {
          summary: `Create a new ${input.type.replace("_", " ")} account "${input.name}" in ${input.currency}.`,
          fields,
        });
      }),
  );

  server.registerTool(
    "proposeUpdateAccount",
    {
      description:
        "Propose updating an account's name or balance fields. NOTE: balance fields (balanceMinor, creditLimitMinor, creditUsedMinor, marketValueMinor) represent manual corrections to the stored value only -- do NOT use this to record a transaction or contribution. Does NOT update -- creates a proposal; the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: proposeUpdateAccountSchema.shape,
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeUpdateAccount", "write", async () => {
        const input = proposeUpdateAccountSchema.parse(rawInput);
        const acc = await getAccount(ctx, input.accountId);
        const label = acc?.name ?? input.accountId;
        return proposeCommand(ctx, "mcp", "updateAccount", input, {
          summary: `Update account "${label}".`,
          fields: [
            { label: "Account", value: label },
            ...(input.name ? [{ label: "New name", value: input.name }] : []),
          ],
        });
      }),
  );

  server.registerTool(
    "proposeArchiveAccount",
    {
      description: "Propose archiving an account. The account must have no active savings goals referencing it. Does NOT archive -- creates a proposal; the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: proposeArchiveAccountSchema.shape,
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeArchiveAccount", "write", async () => {
        const input = proposeArchiveAccountSchema.parse(rawInput);
        const acc = await getAccount(ctx, input.accountId);
        const label = acc?.name ?? input.accountId;
        return proposeCommand(ctx, "mcp", "archiveAccount", input, {
          summary: `Archive account "${label}". It will no longer appear in Safe-to-Spend or new transactions.`,
          fields: [{ label: "Account", value: label }],
        });
      }),
  );

  server.registerTool(
    "proposeCreateBill",
    {
      description: "Propose creating a new recurring bill definition. Does NOT create the bill -- creates a proposal; the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: proposeCreateBillSchema.shape,
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeCreateBill", "write", async () => {
        const input = proposeCreateBillSchema.parse(rawInput);
        const privacyModeEnabled = await isPrivacyModeEnabled(ctx);
        const amountText = input.expectedAmountMinor ? describeAmountForProvider(input.expectedAmountMinor, "INR", privacyModeEnabled) : "variable amount";
        const todayIso = new Date().toISOString().slice(0, 10);
        const initialExpectedDate = predictNextOccurrence(todayIso, input.recurrenceInterval);
        return proposeCommand(ctx, "mcp", "createBill", { ...input, initialExpectedDate }, {
          summary: `Create a ${input.recurrenceInterval} bill for "${input.merchantPattern}" (${amountText}).`,
          fields: [
            { label: "Merchant", value: input.merchantPattern },
            { label: "Recurrence", value: input.recurrenceInterval },
            { label: "Expected amount", value: amountText },
          ],
        });
      }),
  );

  server.registerTool(
    "proposeUpdateBill",
    {
      description: "Propose updating a recurring bill definition. Does NOT update -- creates a proposal; the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: proposeUpdateBillSchema.shape,
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeUpdateBill", "write", async () => {
        const input = proposeUpdateBillSchema.parse(rawInput);
        return proposeCommand(ctx, "mcp", "updateBill", input, {
          summary: `Update bill ${input.billId}${input.merchantPattern ? ` ("${input.merchantPattern}")` : ""}.`,
          fields: [{ label: "Bill ID", value: input.billId }, ...(input.merchantPattern ? [{ label: "Merchant", value: input.merchantPattern }] : [])],
        });
      }),
  );

  server.registerTool(
    "proposeCreateCategory",
    {
      description: "Propose creating a new transaction category. Does NOT create the category -- creates a proposal; the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: proposeCreateCategorySchema.shape,
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeCreateCategory", "write", async () => {
        const input = proposeCreateCategorySchema.parse(rawInput);
        return proposeCommand(ctx, "mcp", "createCategory", input, {
          summary: `Create a new category "${input.name}".`,
          fields: [{ label: "Name", value: input.name }],
        });
      }),
  );

  server.registerTool(
    "proposeUpdateCategory",
    {
      description: "Propose renaming or changing the icon of a transaction category. Does NOT update -- creates a proposal; the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: proposeUpdateCategorySchema.shape,
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeUpdateCategory", "write", async () => {
        const input = proposeUpdateCategorySchema.parse(rawInput);
        const catName = await categoryName(ctx, input.categoryId);
        return proposeCommand(ctx, "mcp", "updateCategory", input, {
          summary: `Update category "${catName}"${input.name ? ` → rename to "${input.name}"` : ""}.`,
          fields: [{ label: "Category", value: catName }, ...(input.name ? [{ label: "New name", value: input.name }] : [])],
        });
      }),
  );

  server.registerTool(
    "proposeDeleteCategory",
    {
      description:
        "Propose deleting a category and reassigning its transactions to a replacement category. Both categoryId and reassignToCategoryId are required. Does NOT delete -- creates a proposal; the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: proposeDeleteCategorySchema.shape,
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeDeleteCategory", "write", async () => {
        const input = proposeDeleteCategorySchema.parse(rawInput);
        const [catName, replaceName] = await Promise.all([categoryName(ctx, input.categoryId), categoryName(ctx, input.reassignToCategoryId)]);
        return proposeCommand(ctx, "mcp", "deleteCategory", input, {
          summary: `Delete category "${catName}" and reassign its transactions to "${replaceName}".`,
          fields: [
            { label: "Delete", value: catName },
            { label: "Reassign to", value: replaceName },
          ],
        });
      }),
  );

  server.registerTool(
    "proposeUpdateGoal",
    {
      description: "Propose updating a savings goal's name, target, target date, funding account, or term. Does NOT update -- creates a proposal; the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: proposeUpdateGoalSchema.shape,
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeUpdateGoal", "write", async () => {
        const input = proposeUpdateGoalSchema.parse(rawInput);
        const gName = await goalName(ctx, input.goalId);
        return proposeCommand(ctx, "mcp", "updateGoal", input, {
          summary: `Update goal "${gName}"${input.name ? ` → rename to "${input.name}"` : ""}.`,
          fields: [{ label: "Goal", value: gName }, ...(input.name ? [{ label: "New name", value: input.name }] : [])],
        });
      }),
  );

  server.registerTool(
    "proposeArchiveGoal",
    {
      description: "Propose archiving a savings goal. The goal is hidden but its history is retained. Does NOT archive -- creates a proposal; the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: proposeArchiveGoalSchema.shape,
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeArchiveGoal", "write", async () => {
        const input = proposeArchiveGoalSchema.parse(rawInput);
        const gName = await goalName(ctx, input.goalId);
        return proposeCommand(ctx, "mcp", "archiveGoal", input, {
          summary: `Archive goal "${gName}".`,
          fields: [{ label: "Goal", value: gName }],
        });
      }),
  );

  server.registerTool(
    "proposeWithdrawContribution",
    {
      description: "Propose withdrawing money from a savings goal back into an account. Does NOT move any money -- creates a proposal; the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: proposeWithdrawContributionSchema.shape,
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeWithdrawContribution", "write", async () => {
        const input = proposeWithdrawContributionSchema.parse(rawInput);
        const privacyModeEnabled = await isPrivacyModeEnabled(ctx);
        const [gName, accName] = await Promise.all([goalName(ctx, input.goalId), accountName(ctx, input.accountId)]);
        const amountText = describeAmountForProvider(input.amountMinor, "INR", privacyModeEnabled);
        return proposeCommand(ctx, "mcp", "withdrawContribution", input, {
          summary: `Withdraw ${amountText} from goal "${gName}" back into ${accName}.`,
          fields: [
            { label: "Goal", value: gName },
            { label: "To account", value: accName },
            { label: "Amount", value: amountText },
          ],
        });
      }),
  );

  server.registerTool(
    "proposeUpdateBudget",
    {
      description:
        "Stage a budget limit change. Supply the budgetId from getBudgetStatus and the new amountMinor. Returns confirmationId + preview. When the user confirms, call confirmMcpAction(confirmationId).",
      inputSchema: { budgetId: z.string().uuid(), ...updateBudgetSchema.shape },
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeUpdateBudget", "write", async () => {
        const { budgetId, ...rest } = updateBudgetSchema.extend({ budgetId: z.string().uuid() }).parse(rawInput);
        const privacyModeEnabled = await isPrivacyModeEnabled(ctx);
        const amountText = describeAmountForProvider(rest.amountMinor, "INR", privacyModeEnabled);
        return proposeCommand(ctx, "mcp", "updateBudget", { budgetId, ...rest }, {
          summary: `Update budget to ${amountText}.`,
          fields: [
            { label: "Budget ID", value: budgetId },
            { label: "New limit", value: amountText },
          ],
        });
      }),
  );

  server.registerTool(
    "proposeDeleteBudget",
    {
      description: "Stage deletion of a budget. Supply the budgetId from getBudgetStatus. Returns confirmationId; when the user confirms, call confirmMcpAction(confirmationId). This removes the budget and optionally all recurring occurrences.",
      inputSchema: { budgetId: z.string().uuid(), deleteUpcoming: z.boolean().optional() },
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeDeleteBudget", "write", async () => {
        const { budgetId, deleteUpcoming } = z.object({ budgetId: z.string().uuid(), deleteUpcoming: z.boolean().optional() }).parse(rawInput);
        const commandType = deleteUpcoming ? "deleteBudgetAndUpcoming" : "deleteBudget";
        return proposeCommand(ctx, "mcp", commandType, { budgetId }, {
          summary: `Delete budget${deleteUpcoming ? " and all future occurrences" : ""}.`,
          fields: [
            { label: "Budget ID", value: budgetId },
            { label: "Delete upcoming", value: deleteUpcoming ? "Yes" : "No" },
          ],
        });
      }),
  );

  server.registerTool(
    "proposeUpdateProfile",
    {
      description: "Propose updating the user's display name, preferred currency, or timezone. Does NOT update -- creates a proposal; the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: proposeUpdateProfileSchema.shape,
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeUpdateProfile", "write", async () => {
        const input = proposeUpdateProfileSchema.parse(rawInput);
        const fields: ProposalPreviewField[] = [];
        if (input.displayName !== undefined) fields.push({ label: "Display name", value: input.displayName ?? "(clear)" });
        if (input.preferredCurrency !== undefined) fields.push({ label: "Currency", value: input.preferredCurrency });
        if (input.timezone !== undefined) fields.push({ label: "Timezone", value: input.timezone });
        return proposeCommand(ctx, "mcp", "updateProfile", input, {
          summary: `Update profile settings.`,
          fields,
        });
      }),
  );

  server.registerTool(
    "proposeUpdatePrivacyMode",
    {
      description: "Propose enabling or disabling Privacy Mode (hides monetary amounts from AI tools). Does NOT change the setting -- creates a proposal; the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: proposeUpdatePrivacyModeSchema.shape,
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeUpdatePrivacyMode", "write", async () => {
        const input = proposeUpdatePrivacyModeSchema.parse(rawInput);
        return proposeCommand(ctx, "mcp", "updatePrivacyMode", input, {
          summary: `${input.enabled ? "Enable" : "Disable"} Privacy Mode.`,
          fields: [{ label: "Privacy Mode", value: input.enabled ? "ON" : "OFF" }],
        });
      }),
  );

  server.registerTool(
    "proposeRevokeMcpSession",
    {
      description:
        "Propose revoking an MCP session. The current session cannot revoke itself. Use listMcpSessions to find session IDs. Does NOT revoke -- creates a proposal; the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: proposeRevokeMcpSessionSchema.shape,
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeRevokeMcpSession", "write", async () => {
        const input = proposeRevokeMcpSessionSchema.parse(rawInput);
        if (input.sessionId === ctx.mcpSessionId) {
          throw new Error("A session cannot revoke itself. Use a different MCP client to revoke this session.");
        }
        const sessions = await listMcpSessions(ctx);
        const session = sessions.find((s) => s.id === input.sessionId);
        if (!session) throw new Error("MCP session not found.");
        return proposeCommand(ctx, "mcp", "revokeMcpSession", input, {
          summary: `Revoke MCP session "${session.clientName}" (created ${session.createdAt}).`,
          fields: [
            { label: "Session", value: session.clientName },
            { label: "Created", value: session.createdAt },
          ],
        });
      }),
  );

  // ── Goal Contribution Plan tools (planning only, no money movement) ──
  // These use the same propose → confirm architecture as all other write
  // tools. Plans are not financial operations but still impact the user's
  // planning state, so user approval is required before execution.

  server.registerTool(
    "proposeCreateGoalContributionPlan",
    {
      description:
        "Create a contribution plan (reminder schedule) for a savings goal. PLANNING ONLY — does NOT move money or make automatic transfers. Sets up a reminder schedule so the user is notified when it is time to make a contribution. Returns a proposal the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: {
        goalId: z.string().uuid(),
        frequency: z.enum(["daily", "weekly", "monthly", "quarterly", "half_yearly", "yearly"]),
        amountMinor: z.number().int().positive(),
        anchorDay: z.number().int().min(1).max(31).optional(),
        timezone: z.string().optional(),
        startDate: z.string().optional(),
      },
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeCreateGoalContributionPlan", "write", async () => {
        const input = createGoalContributionPlanSchema.parse(rawInput);
        const privacyMode = await isPrivacyModeEnabled(ctx);
        const amountText = describeAmountForProvider(input.amountMinor, "INR", privacyMode);
        const gName = await goalName(ctx, input.goalId);
        const nextDueAt = calculateNextOccurrence(input.frequency, input.anchorDay ?? null, null);
        const freqLabel = FREQUENCY_LABELS[input.frequency];
        return proposeCommand(ctx, "mcp", "createGoalContributionPlan", {
          goalId: input.goalId,
          frequency: input.frequency,
          amountMinor: input.amountMinor,
          anchorDay: input.anchorDay ?? null,
          timezone: input.timezone ?? "Asia/Kolkata",
          startDate: input.startDate ?? new Date().toISOString().slice(0, 10),
          nextDueAt: nextDueAt.toISOString(),
        }, {
          summary: `Set up a ${freqLabel} contribution plan of ${amountText} for goal "${gName}". Reminder only — no automatic transfers.`,
          fields: [
            { label: "Goal", value: gName },
            { label: "Frequency", value: freqLabel },
            { label: "Amount per period", value: amountText },
            { label: "First reminder", value: nextDueAt.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) },
          ],
        });
      }),
  );

  server.registerTool(
    "proposeUpdateGoalContributionPlan",
    {
      description: "Update an existing contribution plan (reminder schedule). Only changes the reminder schedule — no money moves. Returns a proposal the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: {
        planId: z.string().uuid(),
        frequency: z.enum(["daily", "weekly", "monthly", "quarterly", "half_yearly", "yearly"]).optional(),
        amountMinor: z.number().int().positive().optional(),
        anchorDay: z.number().int().min(1).max(31).optional(),
        timezone: z.string().optional(),
      },
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeUpdateGoalContributionPlan", "write", async () => {
        const { planId, frequency, amountMinor, anchorDay, timezone } = rawInput as { planId: string; frequency?: string; amountMinor?: number; anchorDay?: number; timezone?: string };
        const privacyMode = await isPrivacyModeEnabled(ctx);
        const existingPlan = await getGoalContributionPlanById(ctx, planId);
        const effectiveFrequency = (frequency ?? existingPlan?.frequency ?? "monthly") as Parameters<typeof calculateNextOccurrence>[0];
        const effectiveAnchorDay = anchorDay ?? existingPlan?.anchor_day ?? null;
        const nextDueAt = calculateNextOccurrence(effectiveFrequency, effectiveAnchorDay, null);
        const effectiveAmount = amountMinor ?? existingPlan?.amount_minor;
        const amountText = effectiveAmount ? describeAmountForProvider(effectiveAmount, "INR", privacyMode) : "unchanged";
        const freqLabel = FREQUENCY_LABELS[effectiveFrequency];
        const payload: Record<string, unknown> = { planId, nextDueAt: nextDueAt.toISOString() };
        if (frequency) payload.frequency = frequency;
        if (amountMinor) payload.amountMinor = amountMinor;
        if (anchorDay !== undefined) payload.anchorDay = anchorDay;
        if (timezone) payload.timezone = timezone;
        return proposeCommand(ctx, "mcp", "updateGoalContributionPlan", payload, {
          summary: `Update contribution plan to ${freqLabel} ${amountText}. Reminder only — no automatic transfers.`,
          fields: [
            { label: "Frequency", value: freqLabel },
            { label: "Amount per period", value: amountText },
            { label: "Next reminder", value: nextDueAt.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) },
          ],
        });
      }),
  );

  server.registerTool(
    "proposePauseGoalContributionPlan",
    {
      description: "Pause a contribution plan so reminders stop temporarily. The plan can be resumed later. No money is affected. Returns a proposal the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: { planId: z.string().uuid() },
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposePauseGoalContributionPlan", "write", async () => {
        const { planId } = rawInput as { planId: string };
        return proposeCommand(ctx, "mcp", "pauseGoalContributionPlan", { planId }, {
          summary: "Pause the contribution plan. Reminders will stop until you resume.",
          fields: [{ label: "Action", value: "Pause plan (reminders off)" }],
        });
      }),
  );

  server.registerTool(
    "proposeResumeGoalContributionPlan",
    {
      description: "Resume a paused contribution plan so reminders start again. No money is affected. Returns a proposal the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: { planId: z.string().uuid() },
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeResumeGoalContributionPlan", "write", async () => {
        const { planId } = rawInput as { planId: string };
        const existingPlan = await getGoalContributionPlanById(ctx, planId);
        const frequency = (existingPlan?.frequency ?? "monthly") as Parameters<typeof calculateNextOccurrence>[0];
        const anchorDay = existingPlan?.anchor_day ?? null;
        const nextDueAt = calculateNextOccurrence(frequency, anchorDay, null);
        return proposeCommand(ctx, "mcp", "resumeGoalContributionPlan", { planId, nextDueAt: nextDueAt.toISOString() }, {
          summary: "Resume the contribution plan. Reminders will start again.",
          fields: [
            { label: "Action", value: "Resume plan (reminders on)" },
            { label: "Next reminder", value: nextDueAt.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) },
          ],
        });
      }),
  );

  server.registerTool(
    "proposeDeleteGoalContributionPlan",
    {
      description: "Delete a contribution plan entirely. Removes the reminder schedule but does NOT affect the goal's saved balance or past contributions. Returns a proposal the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: { planId: z.string().uuid() },
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeDeleteGoalContributionPlan", "write", async () => {
        const { planId } = rawInput as { planId: string };
        return proposeCommand(ctx, "mcp", "deleteGoalContributionPlan", { planId }, {
          summary: "Delete the contribution plan. The goal's saved balance is unchanged.",
          fields: [{ label: "Action", value: "Remove reminder schedule (no money affected)" }],
        });
      }),
  );

  // ── Commitment write tools ───────────────────────────────────────────────

  server.registerTool(
    "proposeCreateCommitment",
    {
      description: "Propose adding a new planned commitment (insurance, rent, subscription, etc.) with an optional saving schedule. This is a PLANNING + REMINDER system only. No money is moved automatically. Returns a proposal the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: proposeCreateCommitmentSchema.shape,
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeCreateCommitment", "write", async () => {
        const input = proposeCreateCommitmentSchema.parse(rawInput);
        const privacyMode = await isPrivacyModeEnabled(ctx);
        const amountText = describeAmountForProvider(input.amountMinor, input.currency ?? "INR", privacyMode);
        const accounts = await listAccounts(ctx);
        const paymentAccName = input.paymentAccountId
          ? (accounts.find((a) => a.id === input.paymentAccountId)?.name ?? "selected account")
          : null;
        const reserveAccName = input.reserveAccountId
          ? (accounts.find((a) => a.id === input.reserveAccountId)?.name ?? "selected account")
          : null;
        const fields: ProposalPreviewField[] = [
          { label: "Name", value: input.name },
          { label: "Amount", value: amountText + (input.amountIsEstimate ? " (estimate)" : "") },
          { label: "Payment frequency", value: input.paymentFrequency },
          { label: "Next payment", value: input.nextPaymentDate },
        ];
        if (paymentAccName) fields.push({ label: "Payment account", value: paymentAccName });
        if (reserveAccName) fields.push({ label: "Reserve account", value: reserveAccName });
        if (input.alreadyReservedMinor) {
          const alreadyText = describeAmountForProvider(input.alreadyReservedMinor, input.currency ?? "INR", privacyMode);
          fields.push({ label: "Already protected", value: alreadyText });
        }
        if (input.savingCadence) {
          const saveText = input.savingAmountMinor ? describeAmountForProvider(input.savingAmountMinor, input.currency ?? "INR", privacyMode) : "?";
          fields.push({ label: "Saving schedule", value: `${saveText} ${input.savingCadence} from ${input.firstSavingDate ?? "?"}` });
        }
        return proposeCommand(ctx, "mcp", "createCommitment", { ...input, initialOccurrenceDate: input.nextPaymentDate } as unknown as Record<string, unknown>, {
          summary: `Create commitment "${input.name}" for ${amountText} ${input.paymentFrequency}. Planning only — no automatic transfers.`,
          fields,
        });
      }),
  );

  server.registerTool(
    "proposeUpdateCommitment",
    {
      description: "Propose updating a planned commitment. Returns a proposal the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: { commitmentId: z.string().uuid(), ...proposeUpdateCommitmentSchema.shape },
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeUpdateCommitment", "write", async () => {
        const { commitmentId, ...rest } = rawInput as { commitmentId: string; [k: string]: unknown };
        const input = proposeUpdateCommitmentSchema.parse(rest);
        const commitments = await listCommitments(ctx);
        const name = commitments.find((c) => c.id === commitmentId)?.name ?? "this commitment";
        return proposeCommand(ctx, "mcp", "updateCommitment", { commitmentId, ...input } as Record<string, unknown>, {
          summary: `Update commitment "${name}".`,
          fields: [{ label: "Commitment", value: name }],
        });
      }),
  );

  server.registerTool(
    "proposeDeleteCommitment",
    {
      description: "Propose deleting a planned commitment and all its future occurrences. Returns a proposal the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: proposeDeleteCommitmentSchema.shape,
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeDeleteCommitment", "write", async () => {
        const { commitmentId } = proposeDeleteCommitmentSchema.parse(rawInput);
        const commitments = await listCommitments(ctx);
        const name = commitments.find((c) => c.id === commitmentId)?.name ?? "this commitment";
        return proposeCommand(ctx, "mcp", "deleteCommitment", { commitmentId }, {
          summary: `Delete commitment "${name}". This cannot be undone.`,
          fields: [{ label: "Commitment", value: name }, { label: "Warning", value: "All future occurrences will be removed." }],
        });
      }),
  );

  server.registerTool(
    "proposePauseCommitment",
    {
      description: "Propose pausing a planned commitment so future occurrences stop generating. Returns a proposal the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: proposePauseCommitmentSchema.shape,
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposePauseCommitment", "write", async () => {
        const { commitmentId } = proposePauseCommitmentSchema.parse(rawInput);
        const commitments = await listCommitments(ctx);
        const name = commitments.find((c) => c.id === commitmentId)?.name ?? "this commitment";
        return proposeCommand(ctx, "mcp", "pauseCommitment", { commitmentId }, {
          summary: `Pause commitment "${name}".`,
          fields: [{ label: "Commitment", value: name }, { label: "Action", value: "Pause (future occurrences stop)" }],
        });
      }),
  );

  server.registerTool(
    "proposeResumeCommitment",
    {
      description: "Propose resuming a paused planned commitment. Returns a proposal the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: proposeResumeCommitmentSchema.shape,
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeResumeCommitment", "write", async () => {
        const { commitmentId } = proposeResumeCommitmentSchema.parse(rawInput);
        const commitments = await listCommitments(ctx);
        const name = commitments.find((c) => c.id === commitmentId)?.name ?? "this commitment";
        return proposeCommand(ctx, "mcp", "resumeCommitment", { commitmentId }, {
          summary: `Resume commitment "${name}".`,
          fields: [{ label: "Commitment", value: name }, { label: "Action", value: "Resume" }],
        });
      }),
  );

  server.registerTool(
    "proposeReserveCommitment",
    {
      description: "Propose marking a portion of an account's balance as logically reserved for an upcoming commitment occurrence. This is a LOGICAL protection only. No money moves. Returns a proposal the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: proposeReserveCommitmentSchema.shape,
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeReserveCommitment", "write", async () => {
        const input = proposeReserveCommitmentSchema.parse(rawInput);
        const privacyMode = await isPrivacyModeEnabled(ctx);
        const amountText = describeAmountForProvider(input.reserveAmountMinor, "INR", privacyMode);
        return proposeCommand(ctx, "mcp", "reserveOccurrence", input as unknown as Record<string, unknown>, {
          summary: `Reserve ${amountText} for this commitment occurrence. Logical protection only — no actual transfer.`,
          fields: [
            { label: "Reserve amount", value: amountText },
            { label: "Note", value: "Safe to Spend will reflect this reservation." },
          ],
        });
      }),
  );

  server.registerTool(
    "proposeSkipCommitmentOccurrence",
    {
      description: "Propose skipping one upcoming occurrence of a planned commitment. The occurrence will be marked as skipped. Returns a proposal the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: proposeSkipCommitmentOccurrenceSchema.shape,
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeSkipCommitmentOccurrence", "write", async () => {
        const input = proposeSkipCommitmentOccurrenceSchema.parse(rawInput);
        return proposeCommand(ctx, "mcp", "skipOccurrence", input as unknown as Record<string, unknown>, {
          summary: "Skip this commitment occurrence.",
          fields: [{ label: "Action", value: "Skip (mark as skipped)" }],
        });
      }),
  );

  server.registerTool(
    "proposeMarkCommitmentPaid",
    {
      description: "Propose marking a commitment occurrence as paid (without linking a transaction). Returns a proposal the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: proposeMarkCommitmentPaidSchema.shape,
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeMarkCommitmentPaid", "write", async () => {
        const input = proposeMarkCommitmentPaidSchema.parse(rawInput);
        return proposeCommand(ctx, "mcp", "markOccurrencePaid", input as unknown as Record<string, unknown>, {
          summary: "Mark this commitment occurrence as paid.",
          fields: [{ label: "Action", value: "Mark as paid" }],
        });
      }),
  );

  // ── Financial Plan write tools (Gate 11) ──────────────────────────────
  // Every tool here is propose-only, exactly like every other write tool
  // in this file. Confirming one dispatches through the exact same
  // confirm_command SQL function every other command type already uses
  // (Gate 11's migration extends it with matching Plan branches) -- there
  // is no separate Plan-specific mutation path, and no tool here can move
  // money, change an account balance, or change a Goal's saved amount.
  // "Plan" means financial_plans (a real-life purpose container: a trip,
  // a wedding), never goal_contribution_plans (the unrelated feature
  // above this section).

  server.registerTool(
    "proposeCreatePlan",
    {
      description: "Propose creating a new financial Plan -- a real-life purpose container such as a trip, wedding, or renovation. Different from a Budget (a spending limit), a Goal (a savings target), or a Commitment (an obligated future payment). Returns a proposal the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: createFinancialPlanSchema.shape,
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeCreatePlan", "write", async () => {
        const input = createFinancialPlanSchema.parse(rawInput);
        return proposeCommand(ctx, "mcp", "createPlan", input as unknown as Record<string, unknown>, {
          summary: `Create a new Plan "${input.name}" in ${input.baseCurrency}.`,
          fields: [
            { label: "Name", value: input.name },
            { label: "Currency", value: input.baseCurrency },
            ...(input.startDate ? [{ label: "Start date", value: input.startDate }] : []),
            ...(input.endDate ? [{ label: "End date", value: input.endDate }] : []),
          ],
        });
      }),
  );

  server.registerTool(
    "proposeUpdatePlan",
    {
      description: "Propose updating a Plan's name, description, or dates. Does not touch budget or status -- use proposeUpdatePlanBudget or proposeUpdatePlanStatus for those. Returns a proposal the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: { planId: z.string().uuid(), ...updateFinancialPlanSchema.shape },
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeUpdatePlan", "write", async () => {
        const { planId, ...rest } = rawInput as { planId: string; [k: string]: unknown };
        const input = updateFinancialPlanSchema.parse(rest);
        const pName = await planName(ctx, planId);
        return proposeCommand(ctx, "mcp", "updatePlan", { planId, ...input } as Record<string, unknown>, {
          summary: `Update "${pName}".`,
          fields: [{ label: "Plan", value: pName }],
        });
      }),
  );

  server.registerTool(
    "proposeUpdatePlanBudget",
    {
      description: "Propose setting or clearing a Plan's budget. Pass null to remove the budget. This never touches actual spend, account balances, or transactions -- it only sets the target the Plan is measured against. Returns a proposal the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: { planId: z.string().uuid(), ...setPlanBudgetSchema.shape },
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeUpdatePlanBudget", "write", async () => {
        const { planId, budgetMinor } = rawInput as { planId: string; budgetMinor: number | null };
        const parsed = setPlanBudgetSchema.parse({ budgetMinor });
        const pName = await planName(ctx, planId);
        const privacyMode = await isPrivacyModeEnabled(ctx);
        const amountText = parsed.budgetMinor == null ? "no budget" : describeAmountForProvider(parsed.budgetMinor, "INR", privacyMode);
        return proposeCommand(ctx, "mcp", "updatePlanBudget", { planId, budgetMinor: parsed.budgetMinor }, {
          summary: `Set "${pName}"'s budget to ${amountText}.`,
          fields: [
            { label: "Plan", value: pName },
            { label: "Budget", value: amountText },
          ],
        });
      }),
  );

  server.registerTool(
    "proposeUpdatePlanStatus",
    {
      description: "Propose moving a Plan to a new lifecycle status (active, paused, postponed, completed, archived). A completed or archived Plan can be reopened back to active. Returns a proposal the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: { planId: z.string().uuid(), ...transitionPlanStatusSchema.shape },
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeUpdatePlanStatus", "write", async () => {
        const { planId, targetStatus } = rawInput as { planId: string; targetStatus: string };
        const parsed = transitionPlanStatusSchema.parse({ targetStatus });
        const pName = await planName(ctx, planId);
        return proposeCommand(ctx, "mcp", "updatePlanStatus", { planId, targetStatus: parsed.targetStatus }, {
          summary: `Move "${pName}" to ${parsed.targetStatus}.`,
          fields: [
            { label: "Plan", value: pName },
            { label: "New status", value: parsed.targetStatus },
          ],
        });
      }),
  );

  server.registerTool(
    "proposeDeletePlan",
    {
      description: "Propose permanently deleting a Plan. Only an empty draft Plan (no items, no linked Goal/Commitment/Account, no transactions) can be deleted -- archive a Plan with content instead using proposeUpdatePlanStatus. Never deletes a transaction, Goal, Commitment, or Account. Returns a proposal the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: { planId: z.string().uuid() },
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeDeletePlan", "write", async () => {
        const { planId } = rawInput as { planId: string };
        const pName = await planName(ctx, planId);
        return proposeCommand(ctx, "mcp", "deletePlan", { planId }, {
          summary: `Delete the empty Plan "${pName}". This cannot be undone.`,
          fields: [{ label: "Plan", value: pName }],
        });
      }),
  );

  server.registerTool(
    "proposeCreatePlanItem",
    {
      description: "Propose adding a Plan Item (a line in a Plan such as a flight, hotel, or activity) with an optional estimated amount. This does NOT create a transaction and does NOT change any account balance -- it is a planning line only. An item with no price is a valid, uncategorized state. Returns a proposal the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: { planId: z.string().uuid(), ...createPlanItemSchema.shape },
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeCreatePlanItem", "write", async () => {
        const { planId, ...rest } = rawInput as { planId: string; [k: string]: unknown };
        const input = createPlanItemSchema.parse(rest);
        const pName = await planName(ctx, planId);
        const privacyMode = await isPrivacyModeEnabled(ctx);
        const amountText = input.estimatedAmountMinor != null ? describeAmountForProvider(input.estimatedAmountMinor, input.estimatedCurrency ?? "INR", privacyMode) : "no amount yet";
        return proposeCommand(ctx, "mcp", "addPlanItem", { planId, ...input } as Record<string, unknown>, {
          summary: `Add "${input.name}" (${amountText}) to "${pName}".`,
          fields: [
            { label: "Plan", value: pName },
            { label: "Item", value: input.name },
            { label: "Estimated amount", value: amountText },
          ],
        });
      }),
  );

  server.registerTool(
    "proposeUpdatePlanItem",
    {
      description: "Propose updating a Plan Item's name, amount, category, date, or notes. Does not create a transaction, does not change any account balance, and never touches an existing transaction's own amount. Returns a proposal the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: { planItemId: z.string().uuid(), ...updatePlanItemSchema.shape },
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeUpdatePlanItem", "write", async () => {
        const { planItemId, ...rest } = rawInput as { planItemId: string; [k: string]: unknown };
        const input = updatePlanItemSchema.parse(rest);
        return proposeCommand(ctx, "mcp", "updatePlanItem", { planItemId, ...input } as Record<string, unknown>, {
          summary: "Update this Plan Item.",
          fields: [{ label: "Plan Item ID", value: planItemId }],
        });
      }),
  );

  server.registerTool(
    "proposeUpdatePlanItemStatus",
    {
      description: "Propose moving a Plan Item to a new status (planned, booked, committed, partially_paid, paid, cancelled, skipped). This only changes the item's own status label -- it never creates, verifies, or implies a transaction. A status of 'paid' here is the user's own planning label, not evidence that a transaction exists. Returns a proposal the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: { planItemId: z.string().uuid(), ...transitionPlanItemStatusSchema.shape },
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeUpdatePlanItemStatus", "write", async () => {
        const { planItemId, targetStatus } = rawInput as { planItemId: string; targetStatus: string };
        const parsed = transitionPlanItemStatusSchema.parse({ targetStatus });
        return proposeCommand(ctx, "mcp", "updatePlanItemStatus", { planItemId, targetStatus: parsed.targetStatus }, {
          summary: `Move this Plan Item to ${parsed.targetStatus}.`,
          fields: [
            { label: "Plan Item ID", value: planItemId },
            { label: "New status", value: parsed.targetStatus },
          ],
        });
      }),
  );


  server.registerTool(
    "proposeUpdateTransactionPlan",
    {
      description: "Propose attaching a transaction to a Plan (and optionally to one specific Plan Item), moving it to a different Plan, or detaching it entirely (pass planId null). This is the ONLY way a transaction ever counts as Plan actual spend -- it never creates a transaction, and never changes the transaction's own amount, currency, type, account, category, or date. Returns a proposal the user must approve it in Spenmate (MCP cannot confirm).",
      inputSchema: { transactionId: z.string().uuid(), ...setTransactionPlanSchema.shape },
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeUpdateTransactionPlan", "write", async () => {
        const { transactionId, planId, planItemId } = rawInput as { transactionId: string; planId: string | null; planItemId?: string | null };
        const parsed = setTransactionPlanSchema.parse({ planId, planItemId: planItemId ?? null });
        const pName = parsed.planId ? await planName(ctx, parsed.planId) : null;
        return proposeCommand(ctx, "mcp", "setTransactionPlan", { transactionId, planId: parsed.planId, planItemId: parsed.planItemId ?? null }, {
          summary: pName ? `Attach this transaction to Plan "${pName}".` : "Detach this transaction from its Plan.",
          fields: [
            { label: "Transaction ID", value: transactionId },
            { label: "Plan", value: pName ?? "None (detach)" },
          ],
        });
      }),
  );

  // ── Missing goal operations ──

  server.registerTool(
    "completeGoalNow",
    { description: "Mark a savings goal as completed immediately. Supply goalId from getGoalProgress or listGoals. The goal status changes to completed; no money moves.", inputSchema: { goalId: z.string().uuid() } },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "completeGoalNow", "write", async () => {
        const { goalId } = z.object({ goalId: z.string().uuid() }).parse(rawInput);
        const result = await completeGoal.execute(ctx, { goalId });
        if (!result.ok) throw new Error(result.error.message);
        return { completed: true, goalId };
      }),
  );

  server.registerTool(
    "deleteGoalPermanently",
    { description: "Permanently delete a savings goal and all its contribution history. This cannot be undone. Only call this after the user has explicitly confirmed they want to delete this goal. Supply goalId from getGoalProgress or listGoals.", inputSchema: { goalId: z.string().uuid() } },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "deleteGoalPermanently", "write", async () => {
        const { goalId } = z.object({ goalId: z.string().uuid() }).parse(rawInput);
        const result = await deleteGoal.execute(ctx, { goalId });
        if (!result.ok) throw new Error(result.error.message);
        return { deleted: true, goalId };
      }),
  );

  // ── Missing bill operations ──

  server.registerTool(
    "deleteBillPermanently",
    { description: "Permanently delete a recurring bill definition. Only call after the user explicitly confirms. The bill and its payment history are removed. Supply billId from getUpcomingBills.", inputSchema: { billId: z.string().uuid() } },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "deleteBillPermanently", "write", async () => {
        const { billId } = z.object({ billId: z.string().uuid() }).parse(rawInput);
        const result = await deleteBill.execute(ctx, { billId });
        if (!result.ok) throw new Error(result.error.message);
        return { deleted: true, billId };
      }),
  );

  // ── Vehicle management (direct-execute, write scope required) ──
  // Vehicle operations affect data management, not financial account balances.
  // They execute immediately through the domain command rather than via
  // the propose-confirmation cycle.

  server.registerTool(
    "createVehicle",
    {
      description: "Register a new vehicle in Spenmate. Required: name, vehicleType (motorcycle|scooter|car|ev|truck|van|other), fuelType, odometerUnit (km|miles), fuelUnit (L|gal|kg). Returns the created vehicle record.",
      inputSchema: {
        name: z.string().min(1),
        vehicleType: z.enum(["motorcycle", "scooter", "car", "ev", "truck", "van", "other"]),
        fuelType: z.string(),
        odometerUnit: z.string(),
        fuelUnit: z.string(),
        make: z.string().nullish(),
        model: z.string().nullish(),
        variant: z.string().nullish(),
        manufacturingYear: z.number().int().min(1900).max(2100).nullish(),
        registrationNumber: z.string().nullish(),
        vin: z.string().nullish(),
        transmission: z.string().nullish(),
        tankCapacityMl: z.number().int().positive().nullish(),
        purchaseDate: z.string().nullish(),
        purchaseAmountMinor: z.number().int().nonnegative().nullish(),
        currentOdometer: z.number().nonnegative().optional(),
        notes: z.string().nullish(),
      },
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "createVehicle", "write", async () => {
        const input = rawInput as CreateVehicleInput;
        const result = await createVehicle.execute(ctx, input);
        if (!result.ok) throw new Error(result.error.message);
        return result.value;
      }),
  );

  server.registerTool(
    "updateVehicle",
    {
      description: "Update an existing vehicle's details. Supply vehicleId and only the fields to change. Returns the updated vehicle record.",
      inputSchema: {
        vehicleId: z.string().uuid(),
        name: z.string().min(1).optional(),
        vehicleType: z.enum(["motorcycle", "scooter", "car", "ev", "truck", "van", "other"]).optional(),
        fuelType: z.string().optional(),
        odometerUnit: z.string().optional(),
        fuelUnit: z.string().optional(),
        make: z.string().nullish(),
        model: z.string().nullish(),
        registrationNumber: z.string().nullish(),
        tankCapacityMl: z.number().int().positive().nullish(),
        currentOdometer: z.number().nonnegative().optional(),
        status: z.enum(["active", "archived"]).optional(),
        notes: z.string().nullish(),
      },
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "updateVehicle", "write", async () => {
        const input = rawInput as { vehicleId: string; [key: string]: unknown };
        const result = await updateVehicle.execute(ctx, input as never);
        if (!result.ok) throw new Error(result.error.message);
        return result.value;
      }),
  );

  server.registerTool(
    "deleteVehicle",
    {
      description: "Permanently delete a vehicle and all its fuel, expense, and maintenance records. This cannot be undone. Supply vehicleId from listVehicles.",
      inputSchema: { vehicleId: z.string().uuid() },
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "deleteVehicle", "write", async () => {
        const { vehicleId } = z.object({ vehicleId: z.string().uuid() }).parse(rawInput);
        const result = await deleteVehicle.execute(ctx, { vehicleId });
        if (!result.ok) throw new Error(result.error.message);
        return { deleted: true, vehicleId };
      }),
  );

  server.registerTool(
    "recordFuelFillup",
    {
      description: "Record a fuel fillup for a vehicle. Required: vehicleId, occurredAt (ISO 8601), odometer (in ×10 of vehicle\'s odometerUnit), fuelQuantityMl, currency, fuelType, isFullTank. Optional: totalCostMinor, stationName, notes.",
      inputSchema: {
        vehicleId: z.string().uuid(),
        occurredAt: z.string(),
        odometer: z.number().nonnegative(),
        fuelQuantityMl: z.number().positive(),
        currency: z.string().length(3),
        fuelType: z.string(),
        isFullTank: z.boolean(),
        totalCostMinor: z.number().int().nonnegative().nullish(),
        pricePerUnitMinor: z.number().int().nonnegative().nullish(),
        stationName: z.string().nullish(),
        city: z.string().nullish(),
        notes: z.string().nullish(),
        transactionId: z.string().uuid().nullish(),
      },
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "recordFuelFillup", "write", async () => {
        const input = rawInput as Parameters<typeof createFuelEntry.execute>[1];
        const result = await createFuelEntry.execute(ctx, input);
        if (!result.ok) throw new Error(result.error.message);
        return result.value;
      }),
  );

  server.registerTool(
    "updateFuelFillup",
    {
      description: "Update an existing fuel fillup record. Supply entryId and only the fields to change.",
      inputSchema: {
        entryId: z.string().uuid(),
        occurredAt: z.string().optional(),
        odometer: z.number().nonnegative().optional(),
        fuelQuantityMl: z.number().positive().optional(),
        totalCostMinor: z.number().int().nonnegative().nullish(),
        isFullTank: z.boolean().optional(),
        stationName: z.string().nullish(),
        notes: z.string().nullish(),
      },
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "updateFuelFillup", "write", async () => {
        const input = rawInput as Parameters<typeof updateFuelEntry.execute>[1];
        const result = await updateFuelEntry.execute(ctx, input);
        if (!result.ok) throw new Error(result.error.message);
        return result.value;
      }),
  );

  server.registerTool(
    "deleteFuelFillup",
    {
      description: "Delete a fuel fillup record. Supply entryId from a prior listVehicles call.",
      inputSchema: { entryId: z.string().uuid() },
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "deleteFuelFillup", "write", async () => {
        const { entryId } = z.object({ entryId: z.string().uuid() }).parse(rawInput);
        const result = await deleteFuelEntry.execute(ctx, { entryId });
        if (!result.ok) throw new Error(result.error.message);
        return { deleted: true, entryId };
      }),
  );

  server.registerTool(
    "recordVehicleExpense",
    {
      description: "Record a vehicle expense (service, repair, insurance, etc.). Required: vehicleId, categoryId, amountMinor, currency, occurredAt, accountId. Optional: notes, transactionId.",
      inputSchema: {
        vehicleId: z.string().uuid(),
        categoryId: z.string().uuid(),
        amountMinor: z.number().int().positive(),
        currency: z.string().length(3),
        occurredAt: z.string(),
        accountId: z.string().uuid().nullish(),
        transactionId: z.string().uuid().nullish(),
        notes: z.string().nullish(),
      },
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "recordVehicleExpense", "write", async () => {
        const input = rawInput as Parameters<typeof createVehicleExpense.execute>[1];
        const result = await createVehicleExpense.execute(ctx, input);
        if (!result.ok) throw new Error(result.error.message);
        return result.value;
      }),
  );

  server.registerTool(
    "deleteVehicleExpense",
    {
      description: "Delete a vehicle expense record. Supply expenseId.",
      inputSchema: { expenseId: z.string().uuid() },
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "deleteVehicleExpense", "write", async () => {
        const { expenseId } = z.object({ expenseId: z.string().uuid() }).parse(rawInput);
        const result = await deleteVehicleExpense.execute(ctx, { expenseId });
        if (!result.ok) throw new Error(result.error.message);
        return { deleted: true, expenseId };
      }),
  );

  server.registerTool(
    "recordMaintenanceEntry",
    {
      description: "Record a maintenance entry for a vehicle (oil change, tyre change, service, etc.). Required: vehicleId, maintenanceType, occurredAt, odometerAtService. Optional: notes, costMinor, nextServiceOdometer.",
      inputSchema: {
        vehicleId: z.string().uuid(),
        maintenanceType: z.string(),
        occurredAt: z.string(),
        odometerAtService: z.number().nonnegative(),
        notes: z.string().nullish(),
        costMinor: z.number().int().nonnegative().nullish(),
        nextServiceOdometer: z.number().nonnegative().nullish(),
      },
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "recordMaintenanceEntry", "write", async () => {
        const input = rawInput as Parameters<typeof createMaintenanceRecord.execute>[1];
        const result = await createMaintenanceRecord.execute(ctx, input);
        if (!result.ok) throw new Error(result.error.message);
        return result.value;
      }),
  );

  server.registerTool(
    "deleteMaintenanceEntry",
    {
      description: "Delete a maintenance record. Supply recordId.",
      inputSchema: { recordId: z.string().uuid() },
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "deleteMaintenanceEntry", "write", async () => {
        const { recordId } = z.object({ recordId: z.string().uuid() }).parse(rawInput);
        const result = await deleteMaintenanceRecord.execute(ctx, { recordId });
        if (!result.ok) throw new Error(result.error.message);
        return { deleted: true, recordId };
      }),
  );

  // ── confirmMcpAction ──
  // In-chat proposal execution.  The propose → confirmMcpAction pattern is
  // the primary MCP write flow on clients that support multi-turn tool calls:
  //   1. Call a propose* tool; it validates and stages the payload server-side.
  //   2. Present the returned preview fields to the user for review.
  //   3. When the user confirms ("yes", "ok", etc.), call confirmMcpAction.
  //   4. Report the persisted result.  Do NOT report success before this call.
  //
  // The approvalPath in every propose* response remains as a fallback for
  // clients or users that prefer the Spenmate web approval page.
  //
  // Security preserved:
  //   - MCP OAuth token (same authenticated session validates).
  //   - Payload is never re-transmitted: the server executes what it stored.
  //   - Single-use: a second call with the same confirmationId fails.
  //   - Budget mutations are blocked (require web approval).
  //   - Transfers use the dedicated transfer approval path.
  //   - updatePrivacyMode / updateProfile source=mcp are blocked.

  server.registerTool(
    "confirmMcpAction",
    {
      description:
        "Execute a pending proposal that was created by a propose* tool. " +
        "Call this after the user has reviewed the proposal preview and confirmed they want to proceed. " +
        "Returns the persisted result including the transaction ID or other created record. " +
        "Do not report success before this returns. " +
        "If the user declines, call cancelPendingAction instead.",
      inputSchema: { confirmationId: z.string().uuid() },
    },
    async (rawInput: { confirmationId: string }) =>
      runScopedTool(ctx, "confirmMcpAction", "write", async () => {
        const result = await confirmMcpPendingCommand(ctx, rawInput.confirmationId);
        if (!result.ok) throw new Error(result.error.message);
        return result.result;
      }),
  );

  // ── cancelPendingAction ──

  server.registerTool(
    "cancelPendingAction",
    { description: "Cancel a previously-proposed action without confirming it. The proposal is discarded; nothing was ever mutated.", inputSchema: { confirmationId: z.string() } },
    async (rawInput: { confirmationId: string }) =>
      runScopedTool(ctx, "cancelPendingAction", "write", async () => {
        const input = cancelCommandSchema.parse(rawInput);
        const cancelled = await cancelMcpPendingCommand(ctx, input.confirmationId);
        if (!cancelled) throw new Error("That proposal was not found, was not created by an MCP client, or is not pending.");
        return { cancelled: true };
      }),
  );

  // ── Bulk transaction import tools ──

  server.registerTool(
    "previewBulkTransactions",
    {
      description:
        "Preview a bulk transaction import without creating any proposals. Returns validation summary, duplicate detection, and expected financial impact. Use this BEFORE proposeBulkTransactions to check for issues.",
      inputSchema: previewBulkTransactionsSchema.shape,
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "previewBulkTransactions", "write", async () => {
        const input = previewBulkTransactionsSchema.parse(rawInput);
        const result = await previewBulkTransactions.execute(ctx, input);
        if (!result.ok) throw new Error(result.error.message);
        return result.value;
      }),
  );

  server.registerTool(
    "proposeBulkTransactions",
    {
      description:
        "Create a bulk import proposal for up to 100 transactions in one call. Returns a batchId and approvalPath where the user reviews and confirms all transactions at once. Use this INSTEAD of calling proposeAddExpense/proposeAddIncome repeatedly. Supports idempotencyKey to safely retry interrupted operations without creating duplicate proposals.",
      inputSchema: proposeBulkTransactionsSchema.shape,
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "proposeBulkTransactions", "write", async () => {
        const input = proposeBulkTransactionsSchema.parse(rawInput);
        const result = await proposeBulkTransactions.execute(ctx, input);
        if (!result.ok) throw new Error(result.error.message);
        return result.value;
      }),
  );

  server.registerTool(
    "getBulkTransactionStatus",
    {
      description:
        "Get the current status of a bulk transaction import batch, including which transactions were accepted, rejected, or flagged as duplicates. Use this to check progress or resume an interrupted import.",
      inputSchema: { batchId: z.string().uuid() },
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "getBulkTransactionStatus", "write", async () => {
        const { batchId } = rawInput as { batchId: string };
        const result = await getBulkTransactionStatus.execute(ctx, { batchId });
        if (!result.ok) throw new Error(result.error.message);
        return result.value;
      }),
  );

  server.registerTool(
    "listPendingActions",
    {
      description:
        "List all pending actions for the authenticated user: both individual proposals awaiting confirmation AND bulk import batches awaiting review. Use this to recover after an interrupted session or to check what's outstanding before starting a new import.",
      inputSchema: {},
    },
    async (_rawInput: unknown) =>
      runScopedTool(ctx, "listPendingActions", "write", async () => {
        const result = await listPendingActions.execute(ctx, {});
        if (!result.ok) throw new Error(result.error.message);
        return result.value;
      }),
  );

  server.registerTool(
    "getPendingAction",
    {
      description:
        "Get details of a specific pending action by ID. Works for both individual proposals (confirmationId) and bulk import batches (batchId).",
      inputSchema: { actionId: z.string(), actionType: z.enum(["confirmation", "bulk_import"]) },
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "getPendingAction", "write", async () => {
        const { actionId } = rawInput as { actionId: string; actionType?: string };
        const result = await getPendingAction.execute(ctx, { id: actionId });
        if (!result.ok) throw new Error(result.error.message);
        return result.value;
      }),
  );

  server.registerTool(
    "cancelBulkTransactionProposal",
    {
      description:
        "Cancel a bulk transaction import batch without confirming it. Use this to discard an interrupted or incorrect import before starting fresh.",
      inputSchema: { batchId: z.string().uuid() },
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "cancelBulkTransactionProposal", "write", async () => {
        const { batchId } = rawInput as { batchId: string };
        const result = await cancelBulkTransactionProposal.execute(ctx, { batchId });
        if (!result.ok) throw new Error(result.error.message);
        return result.value;
      }),
  );

  server.registerTool(
    "updateBulkTransactionProposal",
    {
      description:
        "Update one or more staged transactions within a bulk import batch. Use this to correct category assignments, account assignments, or to exclude specific transactions before approving.",
      inputSchema: updateBulkTransactionSchema.shape,
    },
    async (rawInput: unknown) =>
      runScopedTool(ctx, "updateBulkTransactionProposal", "write", async () => {
        const input = updateBulkTransactionSchema.parse(rawInput);
        const result = await updateBulkTransactionProposal.execute(ctx, input);
        if (!result.ok) throw new Error(result.error.message);
        return result.value;
      }),
  );
}
