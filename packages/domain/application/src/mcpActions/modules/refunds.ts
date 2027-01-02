import { z } from "zod";
import { validateNewRefund, type RefundEvent } from "@spencare/domain-core";
import {
  getAccount,
  getRefundEvent,
  getTransaction,
  listRefundEventsForTransaction,
  type TransactionRefundRow,
} from "@spencare/domain-infra";
import {
  createRefundEventSchema,
  transitionRefundEventSchema,
  updateRefundEventSchema,
} from "@spencare/validation";
import { deleteRefund, recordRefund, reverseRefund, transitionRefund, updateRefund } from "../../commands/refunds.js";
import type { AuthContext } from "../../types.js";
import { assertUnchanged, defineMcpAction, isoDate, McpActionError, notFound, unwrap, uuid, type AnyMcpAction, type PreviewHelpers } from "../types.js";

const note = z.string().trim().max(500);

const words = (value: string) => value.replace(/_/g, " ");

async function accountLabel(ctx: AuthContext, accountId: string): Promise<string> {
  const account = await getAccount(ctx.supabase, ctx.userId, accountId);
  if (!account) throw notFound("account");
  return account.name;
}

async function purchase(ctx: AuthContext, transactionId: string) {
  const txn = await getTransaction(ctx.supabase, ctx.userId, transactionId);
  if (!txn) throw notFound("transaction");
  return {
    type: txn.type,
    currency: txn.currency,
    amountMinor: txn.amount_minor,
    label: `${txn.merchant ?? txn.item_name ?? "Transaction"} (${txn.occurred_at.slice(0, 10)})`,
  };
}

async function requireRefund(ctx: AuthContext, refundId: string): Promise<TransactionRefundRow> {
  const refund = await getRefundEvent(ctx.supabase, ctx.userId, refundId);
  if (!refund || refund.deleted_at) throw notFound("refund");
  return refund;
}

/** The same rule `recordRefund` applies at execution, so an impossible refund is never offered for approval. */
async function assertRefundable(ctx: AuthContext, transactionId: string, originalMinor: number, amountMinor: number): Promise<void> {
  const events = await listRefundEventsForTransaction(ctx.supabase, ctx.userId, transactionId);
  const result = validateNewRefund(
    originalMinor,
    events.map((row) => ({
      eventType: row.event_type as RefundEvent["eventType"],
      status: row.status as RefundEvent["status"],
      amountMinor: row.amount_minor,
    })),
    amountMinor,
  );
  if (!result.allowed) {
    throw new McpActionError("refund_exceeds_refundable", "That is more than can still be refunded on this expense.");
  }
}

/** What completing or reversing a refund moves, as it was when the user reviewed it. */
const reviewedState = (refund: TransactionRefundRow) =>
  JSON.stringify([refund.amount_minor, refund.account_id, refund.destination_type, refund.status]);

const pinRefund = {
  pinned: { reviewedRefund: z.string() },
  pin: async (ctx: AuthContext, input: { refundId: string }) => ({ reviewedRefund: reviewedState(await requireRefund(ctx, input.refundId)) }),
};

async function requireReviewedRefund(ctx: AuthContext, input: { refundId: string; reviewedRefund?: unknown }) {
  const refund = await requireRefund(ctx, input.refundId);
  assertUnchanged(input.reviewedRefund, reviewedState(refund), "That refund");
  return refund;
}

/** Mirrors the database state machine so the user gets a useful message early; the database remains the authority. */
async function requireEditableRefund(ctx: AuthContext, refundId: string): Promise<TransactionRefundRow> {
  const refund = await requireRefund(ctx, refundId);
  if (refund.financial_effect_applied || refund.reversed_at) {
    throw new McpActionError(
      "completed_refund_requires_explicit_reversal",
      "A completed or reversed refund can't be edited or deleted. Use proposeReverseRefund for a completed one.",
    );
  }
  return refund;
}

async function describeRefund(ctx: AuthContext, refund: TransactionRefundRow, money: PreviewHelpers["money"]) {
  const original = await purchase(ctx, refund.original_transaction_id);
  return {
    original,
    fields: [
      { label: "Purchase", value: original.label },
      { label: "Type", value: words(refund.event_type) },
      { label: "Amount", value: money(refund.amount_minor, original.currency) },
      { label: "Account", value: await accountLabel(ctx, refund.account_id) },
      { label: "Status", value: refund.status },
      { label: "Date", value: refund.occurred_at },
    ],
  };
}

const recordRefundAction = defineMcpAction({
  name: "proposeRecordRefund",
  description:
    "Propose recording a refund or cancellation against an expense. status 'completed' credits accountId when approved (a credit card gets a statement credit, not income); 'pending' only tracks it. destinationType: statement_credit for a credit card, different_account when accountId is not the purchase account, otherwise same_account. amountMinor is 0 only for cancellation_no_refund. Nothing changes until the user approves in Spenmate. Get originalTransactionId from searchTransactions and accountId from getAccounts.",
  shape: { ...createRefundEventSchema.shape, occurredAt: isoDate, note: note.nullable().optional() },
  check: (input) => {
    const parsed = createRefundEventSchema.safeParse(input);
    if (!parsed.success) {
      throw new McpActionError("validation_error", parsed.error.issues[0]?.message ?? "Invalid refund details.");
    }
  },
  preview: async (ctx, input, { money }) => {
    const original = await purchase(ctx, input.originalTransactionId);
    if (original.type !== "expense") throw new McpActionError("transaction_not_eligible", "Only an expense can be refunded.");
    await assertRefundable(ctx, input.originalTransactionId, original.amountMinor, input.amountMinor);
    const account = await accountLabel(ctx, input.accountId);
    const amount = money(input.amountMinor, original.currency);
    return {
      summary: `Record a ${words(input.eventType)} of ${amount} for ${original.label}.`,
      fields: [
        { label: "Purchase", value: original.label },
        { label: "Purchase amount", value: money(original.amountMinor, original.currency) },
        { label: "Type", value: words(input.eventType) },
        { label: "Amount", value: amount },
        { label: "Refund to", value: account },
        { label: "Status", value: input.status },
        { label: "Date", value: input.occurredAt },
        ...(input.note ? [{ label: "Note", value: input.note }] : []),
      ],
    };
  },
  execute: async (ctx, input) => {
    const value = unwrap(await recordRefund.execute(ctx, input));
    return {
      refundId: value.refund.id,
      transactionId: input.originalTransactionId,
      refundStatus: value.newTransactionRefundStatus,
    };
  },
});

const updateRefundAction = defineMcpAction({
  name: "proposeUpdateRefund",
  description:
    "Propose editing a pending or failed refund. Only supplied fields change; setting status to 'completed' moves the money. Completed refunds can't be edited (use proposeReverseRefund). Nothing changes until the user approves in Spenmate. Get refundId from listRefunds.",
  shape: {
    ...updateRefundEventSchema.shape,
    occurredAt: isoDate.optional(),
    note: note.optional(),
  },
  destructive: true,
  ...pinRefund,
  check: (input) => {
    const { refundId: _refundId, ...changes } = input;
    if (Object.values(changes).every((v) => v === undefined)) {
      throw new McpActionError("validation_error", "Supply at least one field to change.");
    }
  },
  preview: async (ctx, input, { money }) => {
    await requireReviewedRefund(ctx, input);
    const refund = await requireEditableRefund(ctx, input.refundId);
    const { original, fields } = await describeRefund(ctx, refund, money);
    return {
      summary: `Update the ${words(refund.event_type)} for ${original.label}.`,
      fields: [
        ...fields,
        ...(input.amountMinor !== undefined ? [{ label: "New amount", value: money(input.amountMinor, original.currency) }] : []),
        ...(input.accountId !== undefined ? [{ label: "New account", value: await accountLabel(ctx, input.accountId) }] : []),
        ...(input.destinationType !== undefined ? [{ label: "New destination", value: words(input.destinationType) }] : []),
        ...(input.status !== undefined ? [{ label: "New status", value: input.status }] : []),
        ...(input.occurredAt !== undefined ? [{ label: "New date", value: input.occurredAt }] : []),
        ...(input.note !== undefined ? [{ label: "New note", value: input.note }] : []),
      ],
    };
  },
  execute: async (ctx, input) => {
    await requireReviewedRefund(ctx, input);
    const value = unwrap(await updateRefund.execute(ctx, input));
    return { refundId: value.refund.id, refundStatus: value.newTransactionRefundStatus };
  },
});

const deleteRefundAction = defineMcpAction({
  name: "proposeDeleteRefund",
  description:
    "Propose deleting a refund record that has not moved any money. A completed refund must be reversed with proposeReverseRefund instead. Nothing changes until the user approves in Spenmate. Get refundId from listRefunds.",
  shape: { refundId: uuid },
  destructive: true,
  preview: async (ctx, input, { money }) => {
    const refund = await requireEditableRefund(ctx, input.refundId);
    const { original, fields } = await describeRefund(ctx, refund, money);
    return { summary: `Delete the ${words(refund.event_type)} record for ${original.label}.`, fields };
  },
  execute: async (ctx, input) => {
    const value = unwrap(await deleteRefund.execute(ctx, input));
    return { refundId: input.refundId, refundStatus: value.newTransactionRefundStatus };
  },
});

const transitionRefundAction = defineMcpAction({
  name: "proposeTransitionRefund",
  description:
    "Propose moving a pending or failed refund to another status (pending, completed, failed, voided). 'completed' credits the refund account or card when approved and can then only be undone with proposeReverseRefund. Nothing changes until the user approves in Spenmate. Get refundId from listRefunds.",
  shape: transitionRefundEventSchema.shape,
  destructive: true,
  ...pinRefund,
  preview: async (ctx, input, { money }) => {
    await requireReviewedRefund(ctx, input);
    const refund = await requireEditableRefund(ctx, input.refundId);
    const { original, fields } = await describeRefund(ctx, refund, money);
    return {
      summary: `Mark the ${words(refund.event_type)} for ${original.label} as ${input.newStatus}.`,
      fields: [...fields, { label: "New status", value: input.newStatus }],
    };
  },
  execute: async (ctx, input) => {
    await requireReviewedRefund(ctx, input);
    const value = unwrap(await transitionRefund.execute(ctx, input));
    return { refundId: value.refund.id, refundStatus: value.newTransactionRefundStatus };
  },
});

const reverseRefundAction = defineMcpAction({
  name: "proposeReverseRefund",
  description:
    "Propose reversing a completed refund: the money is taken back out of the refund account (or the card's statement credit is undone), a compensating entry is recorded and the refund is voided. Nothing changes until the user approves in Spenmate. Get refundId from listRefunds.",
  shape: { refundId: uuid, note: note.optional() },
  destructive: true,
  ...pinRefund,
  preview: async (ctx, input, { money }) => {
    const refund = await requireReviewedRefund(ctx, input);
    if (refund.reversed_at || refund.status !== "completed" || !refund.financial_effect_applied) {
      throw new McpActionError("refund_not_completed", "Only a completed refund that hasn't been reversed can be reversed.");
    }
    const { original, fields } = await describeRefund(ctx, refund, money);
    return {
      summary: `Reverse the ${money(refund.amount_minor, original.currency)} refund for ${original.label}.`,
      fields: [...fields, ...(input.note ? [{ label: "Note", value: input.note }] : [])],
    };
  },
  execute: async (ctx, input) => {
    await requireReviewedRefund(ctx, input);
    unwrap(await reverseRefund.execute(ctx, input));
    return { refundId: input.refundId, reversed: true };
  },
});

export const refundActions: AnyMcpAction[] = [
  recordRefundAction,
  updateRefundAction,
  deleteRefundAction,
  transitionRefundAction,
  reverseRefundAction,
];
