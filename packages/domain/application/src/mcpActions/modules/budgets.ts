import { proposeRecommendedBudgetSchema, updateBudgetSchema } from "@spencare/validation";
import { createBudget, deleteBudget, deleteBudgetAndUpcoming, updateBudget } from "../../commands/budgets.js";
import { currentBudgetPeriodStart, getBudgetRecommendations } from "../../queries/budgetRecommendations.js";
import { getBudget, listBudgets } from "../../queries/budgets.js";
import { listCategories } from "../../queries/transactions.js";
import type { AuthContext } from "../../types.js";
import { assertUnchanged, defineMcpAction, McpActionError, notFound, unwrap, uuid, type AnyMcpAction } from "../types.js";
import { z } from "zod";

/** The amount always comes from recorded history, never from the MCP client. */
async function recommend(ctx: AuthContext, input: { categoryId: string; periodStart?: string; reviewedLimitMinor?: unknown }) {
  const periodStart = input.periodStart ?? currentBudgetPeriodStart();
  const [recommendations, existing] = await Promise.all([
    getBudgetRecommendations(ctx, periodStart, { categoryId: input.categoryId }),
    listBudgets(ctx, { periodStart }),
  ]);
  const recommendation = recommendations[0];
  if (!recommendation) throw notFound("category");
  if (existing.some((budget) => budget.category_id === input.categoryId)) {
    throw new McpActionError("budget_exists", "A budget already exists for that category and month. Use proposeUpdateBudget.");
  }
  if (!recommendation.eligible) {
    throw new McpActionError(
      recommendation.reason,
      recommendation.reason === "insufficient_history"
        ? `Can't recommend a limit yet: recorded activity is available in ${recommendation.observedMonths} of the 3 completed months.`
        : "The recorded spending is outside the supported budget range.",
    );
  }
  assertUnchanged(input.reviewedLimitMinor, recommendation.suggestedLimitMinor, "The recorded spending behind this limit");
  return { periodStart, recommendation };
}

async function requireBudget(ctx: AuthContext, budgetId: string) {
  const budget = await getBudget(ctx, budgetId);
  if (!budget) throw notFound("budget");
  const category = (await listCategories(ctx)).find((c) => c.id === budget.category_id);
  return { budget, categoryName: category?.name ?? "Category" };
}

const proposeRecommendedBudget = defineMcpAction({
  name: "proposeRecommendedBudget",
  description:
    "Propose a new monthly budget for a category. The limit is calculated from the 3 completed months of recorded spending; you cannot choose it. Nothing changes until the user approves in Spenmate. Get categoryId from listCategories or getBudgetRecommendations; periodStart is the first day of the month.",
  shape: proposeRecommendedBudgetSchema.shape,
  pinned: { reviewedLimitMinor: z.number().int() },
  pin: async (ctx, input) => {
    const { periodStart, recommendation } = await recommend(ctx, input);
    return { periodStart, reviewedLimitMinor: recommendation.suggestedLimitMinor };
  },
  preview: async (ctx, input, { money }) => {
    const { periodStart, recommendation } = await recommend(ctx, input);
    const amount = money(recommendation.suggestedLimitMinor);
    return {
      summary: `Create a ${amount} monthly budget for ${recommendation.categoryName}, based on the prior 3 completed months.`,
      fields: [
        { label: "Category", value: recommendation.categoryName },
        { label: "Target month", value: periodStart },
        { label: "Suggested monthly limit", value: amount },
        {
          label: "Method",
          value:
            "Average of the 3 completed months' net category spend (expenses minus linked refunds, floored at zero), rounded up to the next minor unit. Transfers and income are excluded; no buffer is added.",
        },
        ...recommendation.months.map((month) => ({
          label: `${month.periodStart.slice(0, 7)} net recorded spend`,
          value: money(Number(month.spendMinor)),
        })),
      ],
    };
  },
  execute: async (ctx, input) => {
    const { periodStart, recommendation } = await recommend(ctx, input);
    const budget = unwrap(
      await createBudget.execute(ctx, {
        categoryId: input.categoryId,
        periodStart,
        amountMinor: recommendation.suggestedLimitMinor,
      }),
    );
    return { budgetId: budget.id };
  },
});

const proposeUpdateBudget = defineMcpAction({
  name: "proposeUpdateBudget",
  description:
    "Propose changing a budget's limit. With applyToUpcoming the new limit also applies to following months (months edited individually stay as they are); without it only that month changes and stops repeating. Nothing changes until the user approves in Spenmate. Get budgetId from listBudgets.",
  shape: { budgetId: uuid, ...updateBudgetSchema.shape },
  preview: async (ctx, input, { money }) => {
    const { budget, categoryName } = await requireBudget(ctx, input.budgetId);
    return {
      summary: `Change the ${categoryName} budget for ${budget.period_start.slice(0, 7)} to ${money(input.amountMinor)}.`,
      fields: [
        { label: "Category", value: categoryName },
        { label: "Month", value: budget.period_start.slice(0, 7) },
        { label: "Current limit", value: money(budget.amount_minor) },
        { label: "New limit", value: money(input.amountMinor) },
        { label: "Applies to", value: input.applyToUpcoming ? "This month and following months" : "This month only" },
      ],
    };
  },
  execute: async (ctx, input) => ({ budgetId: unwrap(await updateBudget.execute(ctx, input)).id }),
});

const proposeDeleteBudget = defineMcpAction({
  name: "proposeDeleteBudget",
  description:
    "Propose deleting a budget. With deleteUpcoming every later month for that category is deleted too, including ones edited individually. Transactions are not affected. Nothing changes until the user approves in Spenmate. Get budgetId from listBudgets.",
  shape: { budgetId: uuid, deleteUpcoming: z.boolean().optional() },
  destructive: true,
  preview: async (ctx, input, { money }) => {
    const { budget, categoryName } = await requireBudget(ctx, input.budgetId);
    const month = budget.period_start.slice(0, 7);
    return {
      summary: input.deleteUpcoming
        ? `Delete the ${categoryName} budget for ${month} and every later month.`
        : `Delete the ${categoryName} budget for ${month}.`,
      fields: [
        { label: "Category", value: categoryName },
        { label: "Month", value: month },
        { label: "Limit", value: money(budget.amount_minor) },
        { label: "Delete later months", value: input.deleteUpcoming ? "Yes" : "No" },
      ],
    };
  },
  execute: async (ctx, input) => {
    const command = input.deleteUpcoming ? deleteBudgetAndUpcoming : deleteBudget;
    unwrap(await command.execute(ctx, { budgetId: input.budgetId }));
    return { budgetId: input.budgetId, deleted: true };
  },
});

export const budgetActions: AnyMcpAction[] = [proposeRecommendedBudget, proposeUpdateBudget, proposeDeleteBudget];
