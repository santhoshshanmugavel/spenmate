import { z } from "zod";
import { getAccount, listAccounts, listCreditCardPaymentSources, type AccountRow } from "@spencare/domain-infra";
import { sharedFacilityCardSchema } from "@spencare/validation";
import {
  addCardToRelationship,
  closeCreditRelationship,
  createCreditRelationship,
  createCreditRelationshipWithCards,
  createCreditRelationshipWithNewCards,
  listCreditRelationships,
  listRelationshipMembers,
  removeCardFromRelationship,
  setRelationshipPaymentSource,
  updateCreditRelationship,
  type CreditRelationship,
} from "../../commands/creditRelationships.js";
import { removeCardPaymentSource, setCardPaymentSource } from "../../commands/creditCardPaymentSources.js";
import { getCreditCardObligation, setObligationMinimumAmountDue } from "../../services/creditCardPayment.js";
import type { AuthContext } from "../../types.js";
import {
  currencyCode,
  defineMcpAction,
  McpActionError,
  minorUnits,
  notFound,
  positiveMinorUnits,
  unwrap,
  uuid,
  type AnyMcpAction,
} from "../types.js";

const relationshipName = z.string().trim().min(1).max(100);

/** Error codes raised by the shared-limit functions, as the web actions word them. */
const RELATIONSHIP_ERRORS: Record<string, string> = {
  cc_relationship_currency_mismatch: "Every card and payment source must use the group's currency.",
  cc_relationship_currency_locked: "Currency cannot be changed while cards are in this group.",
  cc_membership_already_exists: "A selected card is already in a shared group.",
  relationship_has_members: "Remove all cards from this group before closing it.",
  relationship_closed: "This group is closed.",
  relationship_not_found: "That credit group wasn't found.",
  member_not_found: "That card isn't in this group.",
  payment_source_type_not_eligible: "Choose a bank or cash account as the payment source.",
  payment_source_not_found_or_not_owned: "That payment source account wasn't found.",
  invalid_or_incompatible_credit_card: "Every card must be an active credit card in the group's currency.",
  account_not_credit_card_or_not_owned: "Choose an active credit card.",
  standalone_credit_card_limit_required: "Each card needs its own credit limit before it can join a group.",
  shared_relationship_requires_two: "A shared group created with cards needs at least two different cards.",
  valid_individual_limit_required: "Enter the card's own limit from the issuer.",
  invalid_account_identity: "Enter a valid institution and 4-digit number ending for every card.",
  invalid_outstanding: "Enter a valid opening outstanding for every card.",
};

async function relationshipCommand<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof McpActionError) throw err;
    const message = err instanceof Error ? err.message : "";
    const known = Object.entries(RELATIONSHIP_ERRORS).find(([code]) => message.includes(code));
    if (known) throw new McpActionError(known[0], known[1]);
    throw new McpActionError("credit_relationship_failed", "Couldn't update the credit group. Try again.");
  }
}

async function requireRelationship(ctx: AuthContext, relationshipId: string): Promise<CreditRelationship> {
  const found = (await listCreditRelationships(ctx)).find((r) => r.id.toLowerCase() === relationshipId.toLowerCase());
  if (!found) throw notFound("credit group");
  return found;
}

async function requireAccount(ctx: AuthContext, accountId: string): Promise<AccountRow> {
  const account = await getAccount(ctx.supabase, ctx.userId, accountId);
  if (!account) throw notFound("account");
  return account;
}

async function requireCard(ctx: AuthContext, accountId: string): Promise<AccountRow> {
  const account = await requireAccount(ctx, accountId);
  if (account.type !== "credit_card") throw new McpActionError("validation_error", `"${account.name}" is not a credit card.`);
  return account;
}

async function accountName(ctx: AuthContext, accountId: string | null | undefined): Promise<string> {
  if (!accountId) return "None";
  return (await requireAccount(ctx, accountId)).name;
}

const createRelationshipAction = defineMcpAction({
  name: "proposeCreateCreditRelationship",
  description:
    "Propose a shared credit limit group. Pass accountIds (two or more existing credit cards from getAccounts) to move those cards into the group, after which the single shared limit replaces their individual limits; omit accountIds to create an empty group. Use proposeCreateCreditRelationshipWithNewCards for cards that don't exist yet. Nothing changes until the user approves in Spenmate.",
  shape: {
    name: relationshipName,
    creditLimitMinor: positiveMinorUnits,
    currency: currencyCode.optional(),
    accountIds: z.array(uuid).min(2).optional(),
  },
  check: (input) => {
    if (input.accountIds && new Set(input.accountIds).size !== input.accountIds.length) {
      throw new McpActionError("validation_error", "accountIds must be different cards.");
    }
  },
  preview: async (ctx, input, { money }) => {
    const cards = await Promise.all((input.accountIds ?? []).map((id) => requireCard(ctx, id)));
    const currency = input.currency ?? "INR";
    return {
      summary: `Create the shared credit group "${input.name}" with a limit of ${money(input.creditLimitMinor, currency)}.`,
      fields: [
        { label: "Group", value: input.name },
        { label: "Shared limit", value: money(input.creditLimitMinor, currency) },
        { label: "Cards", value: cards.length ? cards.map((c) => c.name).join(", ") : "None yet" },
        ...cards.map((c) => ({
          label: `Individual limit replaced: ${c.name}`,
          value: money(c.credit_limit_minor, c.currency),
        })),
      ],
    };
  },
  execute: async (ctx, input) => {
    const { accountIds, ...base } = input;
    const relationship = await relationshipCommand(() =>
      accountIds ? createCreditRelationshipWithCards(ctx, { ...base, accountIds }) : createCreditRelationship(ctx, base),
    );
    return { relationshipId: relationship.id };
  },
});

const newCard = sharedFacilityCardSchema.strict();

const createRelationshipWithNewCardsAction = defineMcpAction({
  name: "proposeCreateCreditRelationshipWithNewCards",
  description:
    "Propose creating a shared credit limit group together with two or more NEW credit card accounts. outstandingMinor is each card's existing debt. Billing days are 1-31. paymentSourceAccountId is an optional bank or cash account from getAccounts. Nothing changes until the user approves in Spenmate. Don't use this for cards that already exist.",
  shape: {
    name: relationshipName,
    creditLimitMinor: positiveMinorUnits,
    currency: currencyCode.optional(),
    cards: z.array(newCard).min(2),
    paymentSourceAccountId: uuid.nullable().optional(),
  },
  check: (input) => {
    // The shared card schema allows 32 ("last day"), but the database function rejects it.
    if (input.cards.some((c) => c.statementCloseDay === 32 || c.paymentDueDay === 32)) {
      throw new McpActionError("validation_error", "Billing days must be between 1 and 31 for new shared cards.");
    }
  },
  preview: async (ctx, input, { money }) => {
    const currency = input.currency ?? "INR";
    const source = await accountName(ctx, input.paymentSourceAccountId);
    return {
      summary: `Create the shared credit group "${input.name}" with ${input.cards.length} new cards and a limit of ${money(input.creditLimitMinor, currency)}.`,
      fields: [
        { label: "Group", value: input.name },
        { label: "Shared limit", value: money(input.creditLimitMinor, currency) },
        { label: "Payment source", value: source },
        ...input.cards.map((c) => ({
          label: `New card: ${c.name}`,
          value: [
            `${c.institution} ${c.cardNetwork} ending ${c.last4}`,
            `outstanding ${money(c.outstandingMinor, currency)}`,
            ...(c.statementCloseDay ? [`statement day ${c.statementCloseDay}`] : []),
            ...(c.paymentDueDay ? [`due day ${c.paymentDueDay}`] : []),
          ].join(", "),
        })),
      ],
    };
  },
  execute: async (ctx, input) => {
    const relationship = await relationshipCommand(() => createCreditRelationshipWithNewCards(ctx, input));
    return { relationshipId: relationship.id, accountIds: await listRelationshipMembers(ctx, relationship.id) };
  },
});

const updateRelationshipAction = defineMcpAction({
  name: "proposeUpdateCreditRelationship",
  description:
    "Propose changing a shared credit group's name, shared limit or currency (currency only while it has no cards). Only supplied fields change. Nothing changes until the user approves in Spenmate. Get relationshipId from listCreditRelationships.",
  shape: {
    relationshipId: uuid,
    name: relationshipName.optional(),
    creditLimitMinor: positiveMinorUnits.optional(),
    currency: currencyCode.optional(),
  },
  destructive: true,
  check: (input) => {
    if (input.name === undefined && input.creditLimitMinor === undefined && input.currency === undefined) {
      throw new McpActionError("validation_error", "Supply at least one field to change.");
    }
  },
  preview: async (ctx, input, { money }) => {
    const rel = await requireRelationship(ctx, input.relationshipId);
    return {
      summary: `Update the shared credit group "${rel.name}".`,
      fields: [
        { label: "Group", value: rel.name },
        ...(input.name !== undefined ? [{ label: "New name", value: input.name }] : []),
        ...(input.creditLimitMinor !== undefined
          ? [{ label: "Shared limit", value: `${money(rel.creditLimitMinor, rel.currency)} → ${money(input.creditLimitMinor, input.currency ?? rel.currency)}` }]
          : []),
        ...(input.currency !== undefined ? [{ label: "Currency", value: `${rel.currency} → ${input.currency}` }] : []),
      ],
    };
  },
  execute: async (ctx, input) => {
    const { relationshipId, ...patch } = input;
    await relationshipCommand(() => updateCreditRelationship(ctx, relationshipId, patch));
    return { relationshipId };
  },
});

const addCardAction = defineMcpAction({
  name: "proposeAddCardToRelationship",
  description:
    "Propose adding an existing credit card to a shared credit group. The group's shared limit then replaces the card's individual limit. Nothing changes until the user approves in Spenmate. Get relationshipId from listCreditRelationships and accountId from getAccounts.",
  shape: { relationshipId: uuid, accountId: uuid },
  preview: async (ctx, input, { money }) => {
    const rel = await requireRelationship(ctx, input.relationshipId);
    const card = await requireCard(ctx, input.accountId);
    return {
      summary: `Add "${card.name}" to the shared credit group "${rel.name}".`,
      fields: [
        { label: "Group", value: rel.name },
        { label: "Card", value: card.name },
        { label: "Individual limit replaced", value: money(card.credit_limit_minor, card.currency) },
        { label: "Shared limit", value: money(rel.creditLimitMinor, rel.currency) },
      ],
    };
  },
  execute: async (ctx, input) => {
    await relationshipCommand(() => addCardToRelationship(ctx, input.relationshipId, input.accountId));
    return { relationshipId: input.relationshipId, accountId: input.accountId };
  },
});

const removeCardAction = defineMcpAction({
  name: "proposeRemoveCardFromRelationship",
  description:
    "Propose removing a card from a shared credit group. The card becomes standalone with individualLimitMinor, which must be the limit the issuer confirms for that card (ask the user; never guess). Nothing changes until the user approves in Spenmate. Get ids from listCreditRelationships.",
  shape: { relationshipId: uuid, accountId: uuid, individualLimitMinor: positiveMinorUnits },
  destructive: true,
  preview: async (ctx, input, { money }) => {
    const rel = await requireRelationship(ctx, input.relationshipId);
    const card = await requireCard(ctx, input.accountId);
    const members = await listRelationshipMembers(ctx, rel.id);
    if (!members.includes(card.id)) throw notFound("card in that group");
    return {
      summary: `Remove "${card.name}" from the shared credit group "${rel.name}".`,
      fields: [
        { label: "Group", value: rel.name },
        { label: "Card", value: card.name },
        { label: "Card's own limit afterwards", value: money(input.individualLimitMinor, card.currency) },
      ],
    };
  },
  execute: async (ctx, input) => {
    await relationshipCommand(() =>
      removeCardFromRelationship(ctx, input.relationshipId, input.accountId, input.individualLimitMinor),
    );
    return { relationshipId: input.relationshipId, accountId: input.accountId };
  },
});

const setRelationshipSourceAction = defineMcpAction({
  name: "proposeSetRelationshipPaymentSource",
  description:
    "Propose the bank or cash account that pays a shared credit group, or pass accountId null to clear it. No money moves. Nothing changes until the user approves in Spenmate. Get relationshipId from listCreditRelationships and accountId from getAccounts.",
  shape: { relationshipId: uuid, accountId: uuid.nullable() },
  destructive: true,
  preview: async (ctx, input) => {
    const rel = await requireRelationship(ctx, input.relationshipId);
    const [current, next] = await Promise.all([
      accountName(ctx, rel.paymentSourceAccountId),
      accountName(ctx, input.accountId),
    ]);
    return {
      summary: input.accountId ? `Pay "${rel.name}" from "${next}".` : `Clear the payment source of "${rel.name}".`,
      fields: [
        { label: "Group", value: rel.name },
        { label: "Current payment source", value: current },
        { label: "New payment source", value: next },
      ],
    };
  },
  execute: async (ctx, input) => {
    await relationshipCommand(() => setRelationshipPaymentSource(ctx, input.relationshipId, input.accountId));
    return { relationshipId: input.relationshipId, paymentSourceAccountId: input.accountId };
  },
});

const closeRelationshipAction = defineMcpAction({
  name: "proposeCloseCreditRelationship",
  description:
    "Propose closing a shared credit group. It must have no cards left (remove them first) and closing clears its payment source; this cannot be undone. Nothing changes until the user approves in Spenmate. Get relationshipId from listCreditRelationships.",
  shape: { relationshipId: uuid },
  destructive: true,
  preview: async (ctx, input) => {
    const rel = await requireRelationship(ctx, input.relationshipId);
    if ((await listRelationshipMembers(ctx, rel.id)).length > 0) {
      throw new McpActionError("relationship_has_members", "Remove all cards from this group before closing it.");
    }
    return {
      summary: `Close the shared credit group "${rel.name}".`,
      fields: [{ label: "Group", value: rel.name }],
    };
  },
  execute: async (ctx, input) => {
    await relationshipCommand(() => closeCreditRelationship(ctx, input.relationshipId));
    return { relationshipId: input.relationshipId };
  },
});

const setCardSourceAction = defineMcpAction({
  name: "proposeSetCardPaymentSource",
  description:
    "Propose which bank or cash account a credit card's outstanding is reserved from in Safe-to-Spend. Replaces any existing source; no money moves. Nothing changes until the user approves in Spenmate. Get both ids from getAccounts.",
  shape: { creditCardAccountId: uuid, paymentAccountId: uuid },
  destructive: true,
  preview: async (ctx, input) => {
    const card = await requireCard(ctx, input.creditCardAccountId);
    const payment = await requireAccount(ctx, input.paymentAccountId);
    if (payment.type !== "bank" && payment.type !== "cash") {
      throw new McpActionError("validation_error", "Payment account must be a bank or cash account.");
    }
    const existing = (await listCreditCardPaymentSources(ctx.supabase, ctx.userId)).find(
      (s) => s.credit_card_account_id === card.id,
    );
    return {
      summary: `Reserve "${card.name}" payments from "${payment.name}".`,
      fields: [
        { label: "Card", value: card.name },
        { label: "Current payment source", value: await accountName(ctx, existing?.payment_account_id) },
        { label: "New payment source", value: payment.name },
      ],
    };
  },
  execute: async (ctx, input) => {
    const row = unwrap(await setCardPaymentSource.execute(ctx, input));
    return { paymentSourceId: row.id, creditCardAccountId: input.creditCardAccountId };
  },
});

const removeCardSourceAction = defineMcpAction({
  name: "proposeRemoveCardPaymentSource",
  description:
    "Propose removing a credit card's payment source, so its outstanding is no longer reserved in Safe-to-Spend. Nothing changes until the user approves in Spenmate. Get creditCardAccountId from listCardPaymentSources.",
  shape: { creditCardAccountId: uuid },
  destructive: true,
  preview: async (ctx, input) => {
    const card = await requireCard(ctx, input.creditCardAccountId);
    const accounts = await listAccounts(ctx.supabase, ctx.userId, { includeArchived: true });
    const existing = (await listCreditCardPaymentSources(ctx.supabase, ctx.userId)).find(
      (s) => s.credit_card_account_id === card.id,
    );
    if (!existing) throw notFound("payment source");
    return {
      summary: `Remove the payment source of "${card.name}".`,
      fields: [
        { label: "Card", value: card.name },
        { label: "Payment source", value: accounts.find((a) => a.id === existing.payment_account_id)?.name ?? "Unknown account" },
      ],
    };
  },
  execute: async (ctx, input) => {
    unwrap(await removeCardPaymentSource.execute(ctx, input));
    return { creditCardAccountId: input.creditCardAccountId };
  },
});

async function requireObligation(ctx: AuthContext, obligationId: string) {
  const obligation = await getCreditCardObligation(ctx, obligationId);
  if (!obligation) throw notFound("card statement");
  return obligation;
}

const setMinimumDueAction = defineMcpAction({
  name: "proposeSetObligationMinimumDue",
  description:
    "Propose recording the minimum amount due printed on a credit card statement, or null to clear it. Only use the issuer's figure; never calculate one. Nothing changes until the user approves in Spenmate. Get obligationId from listCreditCardObligations.",
  shape: { obligationId: uuid, minimumAmountDueMinor: minorUnits.nullable() },
  destructive: true,
  preview: async (ctx, input, { money }) => {
    const obligation = await requireObligation(ctx, input.obligationId);
    const card = await requireAccount(ctx, obligation.accountId);
    return {
      summary: `Set the minimum due on the ${obligation.statementDate} statement of "${card.name}".`,
      fields: [
        { label: "Card", value: card.name },
        { label: "Statement date", value: obligation.statementDate },
        { label: "Statement balance", value: money(obligation.statementBalanceMinor, card.currency) },
        { label: "Current minimum due", value: money(obligation.minimumAmountDueMinor, card.currency) },
        { label: "New minimum due", value: money(input.minimumAmountDueMinor, card.currency) },
      ],
    };
  },
  execute: async (ctx, input) => {
    // The command updates zero rows silently for a missing id, so look it up first.
    await requireObligation(ctx, input.obligationId);
    try {
      await setObligationMinimumAmountDue(ctx, input.obligationId, input.minimumAmountDueMinor);
    } catch {
      throw new McpActionError("update_failed", "Couldn't save the minimum amount due. Try again.");
    }
    return { obligationId: input.obligationId };
  },
});

export const creditRelationshipActions: AnyMcpAction[] = [
  createRelationshipAction,
  createRelationshipWithNewCardsAction,
  updateRelationshipAction,
  addCardAction,
  removeCardAction,
  setRelationshipSourceAction,
  closeRelationshipAction,
  setCardSourceAction,
  removeCardSourceAction,
  setMinimumDueAction,
];
