import { predictNextOccurrence, projectOccurrenceDates, type PaymentFrequency, type RecurrenceInterval } from "@spencare/domain-core";
import { getAccount } from "../../queries/accounts.js";
import { getCommitmentOccurrence, getPlannedCommitmentById, payCommitmentOccurrenceAtomic } from "../../queries/plannedCommitments.js";
import { listCategories } from "../../queries/transactions.js";
import { getCreditCardObligation, markObligationPaidExternally, matchCreditCardPayment } from "../../services/creditCardPayment.js";
import type { AuthContext } from "../../types.js";
import { assertUnchanged, defineMcpAction, isoDate, McpActionError, notFound, positiveMinorUnits, uuid, type AnyMcpAction } from "../types.js";

interface PayInput {
  occurrenceId: string;
  occurredAt: string;
  accountId?: string;
  categoryId?: string;
  amountMinor?: number;
  reviewedDueDate?: unknown;
  reviewedNextDueDate?: unknown;
}

const pinnedRemaining = {
  pinned: { reviewedRemainingMinor: positiveMinorUnits },
  pin: async (ctx: AuthContext, input: { obligationId: string }) => ({
    reviewedRemainingMinor: (await requireOpenObligation(ctx, input.obligationId)).obligation.remainingMinor,
  }),
};

/** Fills the same defaults the web "Mark paid" sheet does, from the commitment and its occurrence. */
async function resolvePayment(ctx: AuthContext, input: PayInput) {
  const occurrence = await getCommitmentOccurrence(ctx, input.occurrenceId);
  if (!occurrence) throw notFound("commitment payment");
  if (occurrence.status !== "upcoming") {
    throw new McpActionError("occurrence_not_upcoming", "That payment has already been paid or skipped.");
  }
  const commitment = await getPlannedCommitmentById(ctx, occurrence.commitment_id);
  if (!commitment || commitment.deleted_at) throw notFound("commitment");

  const accountId = input.accountId ?? commitment.payment_account_id;
  if (!accountId) throw new McpActionError("account_required", "This commitment has no payment account. Provide accountId.");
  const categoryId = input.categoryId ?? commitment.category_id;
  if (!categoryId) throw new McpActionError("category_required", "This commitment has no category. Provide categoryId.");
  const account = await getAccount(ctx, accountId);
  if (!account) throw notFound("account");
  if (account.is_archived || !["bank", "cash", "credit_card"].includes(account.type)) {
    throw new McpActionError("account_not_eligible", "Pay from an active bank, cash, or credit card account.");
  }
  const nextDueDate = nextDueDateAfter(occurrence.due_date, commitment.payment_frequency, commitment.payment_day_rule ?? null);
  assertUnchanged(input.reviewedDueDate, occurrence.due_date, "The due date of this payment");
  assertUnchanged(input.reviewedNextDueDate, nextDueDate, "The commitment's schedule");
  return { occurrence, commitment, account, categoryId, amountMinor: input.amountMinor ?? occurrence.amount_minor, nextDueDate };
}

/** Mirrors the next-date calculation of the web `markOccurrencePaidAction`. */
function nextDueDateAfter(dueDate: string, frequency: string, dayRule: number | null): string | null {
  if (frequency === "one_time" || frequency === "irregular") return null;
  const dayAfter = new Date(`${dueDate}T00:00:00Z`);
  dayAfter.setUTCDate(dayAfter.getUTCDate() + 1);
  const dates = projectOccurrenceDates(
    dueDate,
    frequency as PaymentFrequency,
    dayAfter.toISOString().slice(0, 10),
    "2100-01-01",
    dayRule ?? undefined,
  );
  return dates[0] ?? predictNextOccurrence(dueDate, frequency as RecurrenceInterval);
}

const proposePayCommitmentOccurrence = defineMcpAction({
  name: "proposePayCommitmentOccurrence",
  description:
    "Propose recording the payment of one commitment occurrence: creates an expense in Spenmate on the chosen account, marks the occurrence paid and schedules the next one. It records the payment in Spenmate only -- no real bank payment is made. Account, category and amount default to the commitment's. Nothing changes until the user approves in Spenmate. Get occurrenceId from listCommitmentOccurrences; occurredAt is the date the money was paid.",
  shape: {
    occurrenceId: uuid,
    occurredAt: isoDate,
    accountId: uuid.optional(),
    categoryId: uuid.optional(),
    amountMinor: positiveMinorUnits.optional(),
  },
  refs: { occurrenceId: "planned_commitment_occurrences" },
  pinned: { reviewedDueDate: isoDate, reviewedNextDueDate: isoDate.nullable() },
  pin: async (ctx, input) => {
    const { occurrence, account, categoryId, amountMinor, nextDueDate } = await resolvePayment(ctx, input);
    return { accountId: account.id, categoryId, amountMinor, reviewedDueDate: occurrence.due_date, reviewedNextDueDate: nextDueDate };
  },
  preview: async (ctx, input, { money }) => {
    const { occurrence, commitment, account, categoryId, amountMinor, nextDueDate: next } = await resolvePayment(ctx, input);
    const category = (await listCategories(ctx)).find((c) => c.id === categoryId);
    if (!category) throw notFound("category");
    const amount = money(amountMinor, commitment.currency);
    return {
      summary: `Record a ${amount} payment for "${commitment.name}" from ${account.name}. Recorded in Spenmate only; no bank payment is made.`,
      fields: [
        { label: "Commitment", value: commitment.name },
        { label: "Due date", value: occurrence.due_date },
        { label: "Paid on", value: input.occurredAt },
        { label: "Amount", value: amount },
        { label: "Account", value: account.name },
        { label: "Category", value: category.name },
        { label: "Effect", value: account.type === "credit_card" ? "Adds an expense to the card's outstanding" : "Adds an expense and lowers the account balance" },
        { label: "Next payment", value: next ?? "None" },
      ],
    };
  },
  execute: async (ctx, input) => {
    const { occurrence, commitment, account, categoryId, amountMinor, nextDueDate } = await resolvePayment(ctx, input);
    try {
      const result = await payCommitmentOccurrenceAtomic(ctx, {
        occurrenceId: occurrence.id,
        commitmentId: commitment.id,
        accountId: account.id,
        categoryId,
        amountMinor,
        itemName: commitment.name,
        occurredAt: input.occurredAt,
        nextDueDate,
      });
      return { occurrenceId: occurrence.id, transactionId: result.transactionId, nextDueDate: result.nextDueDate };
    } catch {
      throw new McpActionError("payment_failed", "Couldn't record that payment. It may already be paid. Check and try again.");
    }
  },
});

async function requireOpenObligation(ctx: AuthContext, obligationId: string, reviewedRemainingMinor?: unknown) {
  const obligation = await getCreditCardObligation(ctx, obligationId);
  if (!obligation) throw notFound("card statement");
  if (obligation.status === "paid" || obligation.remainingMinor <= 0) {
    throw new McpActionError("already_paid", "That statement is already paid.");
  }
  assertUnchanged(reviewedRemainingMinor, obligation.remainingMinor, "The amount still owed on that statement");
  const account = await getAccount(ctx, obligation.accountId);
  if (!account) throw notFound("card account");
  return { obligation, account };
}

const proposeMarkObligationPaidExternally = defineMcpAction({
  name: "proposeMarkObligationPaidExternally",
  description:
    "Propose marking a credit card statement as already paid outside Spenmate. A matching recorded transfer is linked first if there is exactly one; otherwise the remainder is written off as a reconciliation adjustment. No transfer is created and no account balance changes. It cannot be undone. Nothing changes until the user approves in Spenmate. Get obligationId (the statement id) from list_credit_card_statements.",
  shape: { obligationId: uuid },
  ...pinnedRemaining,
  destructive: true,
  preview: async (ctx, input, { money }) => {
    const { obligation, account } = await requireOpenObligation(ctx, input.obligationId, input.reviewedRemainingMinor);
    return {
      summary: `Mark the ${account.name} statement of ${obligation.statementDate} as paid outside Spenmate. This cannot be undone.`,
      fields: [
        { label: "Card", value: account.name },
        { label: "Statement date", value: obligation.statementDate },
        { label: "Due date", value: obligation.dueDate ?? "Not set" },
        { label: "Remaining to settle", value: money(obligation.remainingMinor) },
        { label: "Balances", value: "No transfer is recorded and no account balance changes." },
      ],
    };
  },
  execute: async (ctx, input) => {
    await requireOpenObligation(ctx, input.obligationId, input.reviewedRemainingMinor);
    // Same order as the web action: auto-match first, then settle what is left.
    const match = await matchCreditCardPayment(ctx, input.obligationId);
    const after = await getCreditCardObligation(ctx, input.obligationId);
    if (after?.status !== "paid") {
      const result = await markObligationPaidExternally(ctx, input.obligationId);
      if (!result.ok) throw new McpActionError("mark_paid_failed", "Couldn't mark that statement paid. Try again.");
    }
    return { obligationId: input.obligationId, status: "paid", linkedTransfer: match.outcome === "matched" };
  },
});

const proposeMatchCreditCardPayment = defineMcpAction({
  name: "proposeMatchCreditCardPayment",
  description:
    "Propose linking an already recorded transfer into a credit card to its open statement. Works only when exactly one unlinked transfer falls in the payment window; no money moves and no transaction is created. Nothing changes until the user approves in Spenmate. Get obligationId (the statement id) from list_credit_card_statements.",
  shape: { obligationId: uuid },
  ...pinnedRemaining,
  preview: async (ctx, input, { money }) => {
    const { obligation, account } = await requireOpenObligation(ctx, input.obligationId, input.reviewedRemainingMinor);
    return {
      summary: `Match a recorded card payment to the ${account.name} statement of ${obligation.statementDate}.`,
      fields: [
        { label: "Card", value: account.name },
        { label: "Statement date", value: obligation.statementDate },
        { label: "Due date", value: obligation.dueDate ?? "Not set" },
        { label: "Remaining to pay", value: money(obligation.remainingMinor) },
      ],
    };
  },
  execute: async (ctx, input) => {
    await requireOpenObligation(ctx, input.obligationId, input.reviewedRemainingMinor);
    const match = await matchCreditCardPayment(ctx, input.obligationId);
    if (match.outcome === "needs_review") {
      throw new McpActionError("needs_review", "More than one transfer could be this payment, so none was linked.");
    }
    if (match.outcome === "unmatched") {
      throw new McpActionError("unmatched", "No unlinked transfer to this card was found in the payment window.");
    }
    return {
      obligationId: input.obligationId,
      status: match.newStatus ?? "paid",
      amountAppliedMinor: match.amountAppliedMinor ?? 0,
    };
  },
});

export const commitmentActions: AnyMcpAction[] = [
  proposePayCommitmentOccurrence,
  proposeMarkObligationPaidExternally,
  proposeMatchCreditCardPayment,
];
