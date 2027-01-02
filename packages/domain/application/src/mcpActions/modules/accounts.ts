import { z } from "zod";
import { getAccount, type AccountRow } from "@spencare/domain-infra";
import {
  correctAccountBalanceSchema,
  updateCreditUsedSchema,
  updateInvestmentMarketValueSchema,
} from "@spencare/validation";
import { correctAccountBalance, updateCreditUsed, updateInvestmentMarketValue } from "../../commands/accounts.js";
import type { AuthContext } from "../../types.js";
import { assertUnchanged, defineMcpAction, McpActionError, notFound, unwrap, type AnyMcpAction } from "../types.js";

/*
 * Deliberately absent:
 * - deleting a financial account: accounts are only ever archived
 *   (`proposeArchiveAccount`). `commands/deleteAccount.ts` deletes the whole
 *   Spenmate user and every financial record, so it is never exposed to MCP.
 * - a standalone credit limit change: no canonical application command exists.
 */

async function requireAccount(
  ctx: AuthContext,
  accountId: string,
  types: AccountRow["type"][],
  wrongType: string,
): Promise<AccountRow> {
  const account = await getAccount(ctx.supabase, ctx.userId, accountId);
  if (!account) throw notFound("account");
  if (!types.includes(account.type)) throw new McpActionError("account_type_not_eligible", wrongType);
  return account;
}

/** An overwrite replaces whatever is stored, so the figure it replaces must still be the reviewed one. */
function pinCurrent(column: "balance_minor" | "credit_used_minor" | "market_value_minor") {
  const current = async (ctx: AuthContext, accountId: string) => {
    const account = await getAccount(ctx.supabase, ctx.userId, accountId);
    if (!account) throw notFound("account");
    return String(account[column]);
  };
  return {
    pinned: { reviewedCurrent: z.string() },
    pin: async (ctx: AuthContext, input: { accountId: string }) => ({ reviewedCurrent: await current(ctx, input.accountId) }),
    assert: async (ctx: AuthContext, input: { accountId: string; reviewedCurrent?: unknown }) =>
      assertUnchanged(input.reviewedCurrent, await current(ctx, input.accountId), "The figure being replaced"),
  };
}

const creditUsedPin = pinCurrent("credit_used_minor");
const marketValuePin = pinCurrent("market_value_minor");
const balancePin = pinCurrent("balance_minor");

const updateCreditUsedAction = defineMcpAction({
  name: "proposeUpdateCreditUsed",
  description:
    "Propose correcting the outstanding (used) amount on a credit card. This overwrites the stored figure; it records no transaction or payment, so use proposeTransfer for a real card repayment. Nothing changes until the user approves in Spenmate. Get accountId from getAccounts.",
  shape: updateCreditUsedSchema.shape,
  destructive: true,
  pinned: creditUsedPin.pinned,
  pin: creditUsedPin.pin,
  preview: async (ctx, input, { money }) => {
    await creditUsedPin.assert(ctx, input);
    const account = await requireAccount(ctx, input.accountId, ["credit_card"], "Credit used correction is only available for credit card accounts.");
    return {
      summary: `Correct the outstanding amount on "${account.name}" to ${money(input.creditUsedMinor, account.currency)}.`,
      fields: [
        { label: "Card", value: account.name },
        { label: "Current outstanding", value: money(account.credit_used_minor, account.currency) },
        { label: "New outstanding", value: money(input.creditUsedMinor, account.currency) },
      ],
    };
  },
  execute: async (ctx, input) => {
    await creditUsedPin.assert(ctx, input);
    const row = unwrap(await updateCreditUsed.execute(ctx, input));
    return { accountId: row.id };
  },
});

const updateInvestmentValueAction = defineMcpAction({
  name: "proposeUpdateInvestmentValue",
  description:
    "Propose updating the current market value of an investment account. This overwrites the stored value and records no transaction. Nothing changes until the user approves in Spenmate. Get accountId from getAccounts.",
  shape: updateInvestmentMarketValueSchema.shape,
  destructive: true,
  pinned: marketValuePin.pinned,
  pin: marketValuePin.pin,
  preview: async (ctx, input, { money }) => {
    await marketValuePin.assert(ctx, input);
    const account = await requireAccount(ctx, input.accountId, ["investment"], "Market value correction is only available for investment accounts.");
    return {
      summary: `Set the market value of "${account.name}" to ${money(input.marketValueMinor, account.currency)}.`,
      fields: [
        { label: "Account", value: account.name },
        { label: "Current value", value: money(account.market_value_minor, account.currency) },
        { label: "New value", value: money(input.marketValueMinor, account.currency) },
      ],
    };
  },
  execute: async (ctx, input) => {
    await marketValuePin.assert(ctx, input);
    const row = unwrap(await updateInvestmentMarketValue.execute(ctx, input));
    return { accountId: row.id };
  },
});

const correctBalanceAction = defineMcpAction({
  name: "proposeCorrectAccountBalance",
  description:
    "Propose correcting the balance of a bank or cash account. This overwrites the stored balance without recording income or expense; use the transaction tools for real money movement. Nothing changes until the user approves in Spenmate. Get accountId from getAccounts.",
  shape: correctAccountBalanceSchema.shape,
  destructive: true,
  pinned: balancePin.pinned,
  pin: balancePin.pin,
  preview: async (ctx, input, { money }) => {
    await balancePin.assert(ctx, input);
    const account = await requireAccount(ctx, input.accountId, ["bank", "cash"], "Balance correction is only available for bank and cash accounts.");
    return {
      summary: `Correct the balance of "${account.name}" from ${money(account.balance_minor, account.currency)} to ${money(input.balanceMinor, account.currency)}.`,
      fields: [
        { label: "Account", value: account.name },
        { label: "Current balance", value: money(account.balance_minor, account.currency) },
        { label: "New balance", value: money(input.balanceMinor, account.currency) },
      ],
    };
  },
  execute: async (ctx, input) => {
    await balancePin.assert(ctx, input);
    const row = unwrap(await correctAccountBalance.execute(ctx, input));
    return { accountId: row.id };
  },
});

export const accountActions: AnyMcpAction[] = [updateCreditUsedAction, updateInvestmentValueAction, correctBalanceAction];
