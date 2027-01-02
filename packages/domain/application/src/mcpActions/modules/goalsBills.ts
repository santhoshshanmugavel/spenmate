import { matchTransactionSchema, undoPaidSchema } from "@spencare/validation";
import { z } from "zod";
import { deleteBill, matchTransaction, restoreBill, undoPaid } from "../../commands/bills.js";
import { completeGoal, deleteGoal, restoreGoal } from "../../commands/goals.js";
import { listBillPredictions } from "../../queries/bills.js";
import { getGoal } from "../../queries/goals.js";
import { getTransaction } from "../../queries/transactions.js";
import type { AuthContext } from "../../types.js";
import { assertUnchanged, defineMcpAction, McpActionError, notFound, unwrap, uuid, type AnyMcpAction } from "../types.js";

export interface McpBillDefinitionSummary {
  id: string;
  merchant_pattern: string;
  expected_amount_minor: number | null;
  recurrence_interval: string;
  deleted_at: string | null;
}

/** Bill definitions INCLUDING deleted ones (the canonical queries hide them), so a deleted bill can be named and restored. */
export async function listBillDefinitionsForMcp(ctx: AuthContext): Promise<McpBillDefinitionSummary[]> {
  const { data, error } = await ctx.supabase
    .from("bill_definitions")
    .select("id, merchant_pattern, expected_amount_minor, recurrence_interval, deleted_at")
    .eq("user_id", ctx.userId)
    .order("created_at", { ascending: true });
  if (error) throw error;
  return (data ?? []) as McpBillDefinitionSummary[];
}

async function requireGoal(ctx: AuthContext, goalId: string) {
  const goal = await getGoal(ctx, goalId);
  if (!goal) throw notFound("goal");
  return goal;
}

async function requireBill(ctx: AuthContext, billId: string): Promise<McpBillDefinitionSummary> {
  const bill = (await listBillDefinitionsForMcp(ctx)).find((b) => b.id === billId);
  if (!bill) throw notFound("bill");
  return bill;
}

async function requirePrediction(ctx: AuthContext, predictionId: string) {
  const prediction = (await listBillPredictions(ctx)).find((p) => p.id === predictionId);
  if (!prediction) throw notFound("bill payment");
  return prediction;
}

/** The paid bill and the transaction undoing it would delete, unchanged since it was proposed. */
async function requireUndoablePayment(ctx: AuthContext, input: { predictionId: string; transactionId?: unknown; reviewedAmountMinor?: unknown }) {
  const prediction = await requirePrediction(ctx, input.predictionId);
  if (prediction.status !== "matched" || !prediction.matched_transaction_id) {
    throw new McpActionError("not_matched", "This bill hasn't been marked paid.");
  }
  const txn = await getTransaction(ctx, prediction.matched_transaction_id);
  if (!txn) throw notFound("linked transaction");
  assertUnchanged(input.transactionId, txn.id, "The transaction linked to this bill");
  assertUnchanged(input.reviewedAmountMinor, txn.amount_minor, "The linked transaction's amount");
  return { prediction, txn };
}

const proposeCompleteGoal = defineMcpAction({
  name: "proposeCompleteGoal",
  description:
    "Propose marking a savings goal as completed. No money moves; the goal's 'already saved' amount stops being held back from Safe-to-Spend. Nothing changes until the user approves in Spenmate. Get goalId from getGoalProgress.",
  shape: { goalId: uuid },
  preview: async (ctx, input, { money }) => {
    const goal = await requireGoal(ctx, input.goalId);
    if (goal.status === "completed") throw new McpActionError("already_completed", "That goal is already completed.");
    return {
      summary: `Mark goal "${goal.name}" as completed. No money moves.`,
      fields: [
        { label: "Goal", value: goal.name },
        { label: "Saved", value: money(goal.saved_amount_minor) },
        { label: "Target", value: money(goal.target_amount_minor) },
      ],
    };
  },
  execute: async (ctx, input) => ({ goalId: unwrap(await completeGoal.execute(ctx, input)).id, status: "completed" }),
});

const proposeRestoreGoal = defineMcpAction({
  name: "proposeRestoreGoal",
  description:
    "Propose making an archived or completed savings goal active again. Deleted goals cannot be restored. No money moves. Nothing changes until the user approves in Spenmate. Get goalId from listArchivedGoals (archived) or getGoalProgress (completed).",
  shape: { goalId: uuid },
  preview: async (ctx, input) => {
    const goal = await requireGoal(ctx, input.goalId);
    if (goal.status === "active") throw new McpActionError("already_active", "That goal is already active.");
    return {
      summary: `Restore goal "${goal.name}" to active.`,
      fields: [
        { label: "Goal", value: goal.name },
        { label: "Current status", value: goal.status },
      ],
    };
  },
  execute: async (ctx, input) => ({ goalId: unwrap(await restoreGoal.execute(ctx, input)).id, status: "active" }),
});

const proposeDeleteGoal = defineMcpAction({
  name: "proposeDeleteGoal",
  description:
    "Propose deleting a savings goal. It cannot be undone. Past contribution and withdrawal transactions STAY in the ledger, and money already contributed is NOT returned to any account (withdraw it first if wanted). Nothing changes until the user approves in Spenmate. Get goalId from getGoalProgress or listArchivedGoals.",
  shape: { goalId: uuid },
  destructive: true,
  preview: async (ctx, input, { money }) => {
    const goal = await requireGoal(ctx, input.goalId);
    return {
      summary: `Delete goal "${goal.name}". This cannot be undone. Contributed money is not returned to your accounts.`,
      fields: [
        { label: "Goal", value: goal.name },
        { label: "Saved in this goal", value: money(goal.saved_amount_minor) },
        { label: "Transaction history", value: "Kept. No account balance changes." },
        { label: "Warning", value: "Withdraw first if you want contributed money back in an account." },
      ],
    };
  },
  execute: async (ctx, input) => {
    unwrap(await deleteGoal.execute(ctx, input));
    return { goalId: input.goalId, deleted: true };
  },
});

const proposeDeleteBill = defineMcpAction({
  name: "proposeDeleteBill",
  description:
    "Propose deleting a recurring bill. Its upcoming payments disappear; paid history and transactions are kept, and it can be brought back with proposeRestoreBill. Nothing changes until the user approves in Spenmate. Get billId from listBillDefinitions.",
  shape: { billId: uuid },
  destructive: true,
  preview: async (ctx, input, { money }) => {
    const bill = await requireBill(ctx, input.billId);
    if (bill.deleted_at) throw new McpActionError("already_deleted", "That bill is already deleted.");
    return {
      summary: `Delete the bill "${bill.merchant_pattern}". Paid history and transactions are kept.`,
      fields: [
        { label: "Bill", value: bill.merchant_pattern },
        { label: "Repeats", value: bill.recurrence_interval },
        { label: "Expected amount", value: money(bill.expected_amount_minor) },
      ],
    };
  },
  execute: async (ctx, input) => {
    unwrap(await deleteBill.execute(ctx, input));
    return { billId: input.billId, deleted: true };
  },
});

const proposeRestoreBill = defineMcpAction({
  name: "proposeRestoreBill",
  description:
    "Propose restoring a deleted recurring bill, with its upcoming payments. Nothing changes until the user approves in Spenmate. Get billId from listBillDefinitions (status 'deleted').",
  shape: { billId: uuid },
  preview: async (ctx, input, { money }) => {
    const bill = await requireBill(ctx, input.billId);
    if (!bill.deleted_at) throw new McpActionError("not_deleted", "That bill isn't deleted.");
    return {
      summary: `Restore the bill "${bill.merchant_pattern}".`,
      fields: [
        { label: "Bill", value: bill.merchant_pattern },
        { label: "Repeats", value: bill.recurrence_interval },
        { label: "Expected amount", value: money(bill.expected_amount_minor) },
      ],
    };
  },
  execute: async (ctx, input) => ({ billId: unwrap(await restoreBill.execute(ctx, input)).id, restored: true }),
});

const proposeUndoBillPayment = defineMcpAction({
  name: "proposeUndoBillPayment",
  description:
    "Propose undoing a paid bill. This DELETES the linked expense transaction (even one that existed before it was matched to the bill), reverses its effect on the account, and reopens the bill payment. Nothing changes until the user approves in Spenmate. Get predictionId from listBillDefinitions (payments with status 'matched').",
  shape: undoPaidSchema.shape,
  destructive: true,
  pinned: { transactionId: uuid, reviewedAmountMinor: z.number().int() },
  pin: async (ctx, input) => {
    const { txn } = await requireUndoablePayment(ctx, input);
    return { transactionId: txn.id, reviewedAmountMinor: txn.amount_minor };
  },
  preview: async (ctx, input, { money }) => {
    const { prediction, txn } = await requireUndoablePayment(ctx, input);
    const merchant = prediction.bill_definitions.merchant_pattern;
    return {
      summary: `Undo the payment of "${merchant}" and delete its ${money(txn.amount_minor)} transaction.`,
      fields: [
        { label: "Bill", value: merchant },
        { label: "Transaction to delete", value: txn.merchant ?? txn.item_name ?? "Expense" },
        { label: "Amount", value: money(txn.amount_minor) },
        { label: "Transaction date", value: txn.occurred_at },
        { label: "Warning", value: "The transaction is deleted, even if you recorded it yourself before linking it to this bill." },
      ],
    };
  },
  execute: async (ctx, input) => {
    await requireUndoablePayment(ctx, input);
    unwrap(await undoPaid.execute(ctx, { predictionId: input.predictionId }));
    return { predictionId: input.predictionId, undone: true };
  },
});

const proposeMatchBillPayment = defineMcpAction({
  name: "proposeMatchBillPayment",
  description:
    "Propose linking an EXISTING expense transaction to an open or overdue bill payment. No new transaction is created and no balance changes. Undoing it later (proposeUndoBillPayment) deletes that transaction. Nothing changes until the user approves in Spenmate. Get predictionId from listBillDefinitions and transactionId from searchTransactions.",
  shape: matchTransactionSchema.shape,
  preview: async (ctx, input, { money }) => {
    const prediction = await requirePrediction(ctx, input.predictionId);
    if (prediction.status !== "open" && prediction.status !== "overdue") {
      throw new McpActionError("prediction_already_settled", "This bill has already been settled.");
    }
    const txn = await getTransaction(ctx, input.transactionId);
    if (!txn) throw notFound("transaction");
    if (txn.type !== "expense") throw new McpActionError("transaction_not_eligible", "Only expense transactions can settle a bill.");
    const merchant = prediction.bill_definitions.merchant_pattern;
    return {
      summary: `Link an existing ${money(txn.amount_minor)} expense to the "${merchant}" bill. No new transaction.`,
      fields: [
        { label: "Bill", value: merchant },
        { label: "Bill due", value: prediction.expected_date ?? "Not set" },
        { label: "Transaction", value: txn.merchant ?? txn.item_name ?? "Expense" },
        { label: "Amount", value: money(txn.amount_minor) },
        { label: "Transaction date", value: txn.occurred_at },
      ],
    };
  },
  execute: async (ctx, input) => {
    const prediction = unwrap(await matchTransaction.execute(ctx, input));
    return { predictionId: prediction.id, transactionId: input.transactionId, status: "matched" };
  },
});

export const goalBillActions: AnyMcpAction[] = [
  proposeCompleteGoal,
  proposeRestoreGoal,
  proposeDeleteGoal,
  proposeDeleteBill,
  proposeRestoreBill,
  proposeUndoBillPayment,
  proposeMatchBillPayment,
];
