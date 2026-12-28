import {
  createAccountSchema,
  updateAccountSchema,
  correctAccountBalanceSchema,
  updateCreditUsedSchema,
  updateInvestmentMarketValueSchema,
  type CreateAccountInput,
  type UpdateAccountInput,
  type CorrectAccountBalanceInput,
  type UpdateCreditUsedInput,
  type UpdateInvestmentMarketValueInput,
} from "@spencare/validation";
import { isSameMonthCreditCardBillingConfigValid } from "@spencare/domain-core";
import {
  callArchiveAccount,
  createAccount as createAccountRow,
  correctAccountBalance as correctAccountBalanceRow,
  updateCreditUsed as updateCreditUsedRow,
  updateInvestmentMarketValue as updateInvestmentMarketValueRow,
  getAccount as getAccountRow,
  listGoals as listGoalsRow,
  updateAccount as updateAccountRow,
  type AccountRow,
} from "@spencare/domain-infra";
import { err, ok, type AuthContext, type Command, type DomainError, type Result } from "../types.js";

/**
 * Exactly the three commands domain-architecture.md §3 lists --
 * createAccount, updateAccount, archiveAccount. No deleteAccount, no
 * restoreAccount (not in the approved list -- Phase 7 §5: "do not invent
 * commands simply because they are common").
 */

export const createAccount: Command<CreateAccountInput, AccountRow> = {
  name: "createAccount",
  consequential: false,
  async execute(ctx: AuthContext, input: CreateAccountInput): Promise<Result<AccountRow>> {
    const parsed = createAccountSchema.safeParse(input);
    if (!parsed.success) {
      return err({
        code: "validation_error",
        message: parsed.error.issues[0]?.message ?? "Invalid account details.",
      });
    }
    const data = parsed.data;
    try {
      const row = await createAccountRow(ctx.supabase, ctx.userId, {
        type: data.type,
        name: data.name,
        currency: data.currency,
        ...(data.type === "bank"
          ? { balanceMinor: data.balanceMinor, institution: data.institution, last4: data.last4 }
          : {}),
        ...(data.type === "cash" ? { balanceMinor: data.balanceMinor } : {}),
        ...(data.type === "credit_card"
          ? {
              creditLimitMinor: data.creditLimitMinor,
              creditUsedMinor: data.creditUsedMinor,
              statementCloseDay: data.statementCloseDay ?? null,
              paymentDueDay: data.paymentDueDay ?? null,
              dueDateRelationship:
                data.statementCloseDay != null && data.paymentDueDay != null
                  ? data.dueDateRelationship ?? "following_month"
                  : null,
              institution: data.institution,
              last4: data.last4,
              cardNetwork: data.cardNetwork ?? null,
            }
          : {}),
        ...(data.type === "investment" ? { marketValueMinor: data.marketValueMinor } : {}),
      });
      return ok(row);
    } catch {
      return err({ code: "create_failed", message: "Couldn't create the account. Try again." });
    }
  },
};

export interface UpdateAccountCommandInput extends UpdateAccountInput {
  accountId: string;
}

export const updateAccount: Command<UpdateAccountCommandInput, AccountRow> = {
  name: "updateAccount",
  consequential: false,
  async execute(ctx: AuthContext, input: UpdateAccountCommandInput): Promise<Result<AccountRow>> {
    const { accountId, ...rest } = input;
    if (!accountId) {
      return err({ code: "validation_error", message: "Missing account id." });
    }
    const parsed = updateAccountSchema.safeParse(rest);
    if (!parsed.success) {
      return err({
        code: "validation_error",
        message: parsed.error.issues[0]?.message ?? "Invalid account details.",
      });
    }
    // Identity fields (institution/last4) are only meaningful for bank and
    // credit_card accounts. The non-discriminated updateAccountSchema cannot
    // enforce this at the type level, so it is enforced here server-side.
    // Captured in this outer-scoped variable so the catch block below can
    // word the `invalid_account_identity` trigger rejection for the right
    // account type, without a second DB round-trip -- this fetch already
    // only runs when institution/last4 is part of the update, which is
    // exactly the same condition under which that trigger can fire (it
    // only fires on UPDATE OF type, institution, last4).
    let identityAccountType: AccountRow["type"] | undefined;
    if (parsed.data.institution !== undefined || parsed.data.last4 !== undefined) {
      const identityAccount = await getAccountRow(ctx.supabase, ctx.userId, accountId);
      if (!identityAccount) {
        return err({ code: "not_found", message: "That account no longer exists." });
      }
      if (identityAccount.type !== "bank" && identityAccount.type !== "credit_card") {
        return err({
          code: "validation_error",
          message: "Institution and account or card digits can only be set on bank and credit card accounts.",
        });
      }
      identityAccountType = identityAccount.type;
    }

    // Bill-due-day is only meaningful for credit cards -- the shared
    // (non-discriminated) updateAccountSchema can't express that at the
    // type level, so it's enforced here, server-side, never trusting the
    // client to only send this field for the right account type.
    if (
      parsed.data.paymentDueDay !== undefined ||
      parsed.data.statementCloseDay !== undefined ||
      parsed.data.dueDateRelationship !== undefined
    ) {
      const existing = await getAccountRow(ctx.supabase, ctx.userId, accountId);
      if (!existing) {
        return err({ code: "not_found", message: "That account no longer exists." });
      }
      if (existing.type !== "credit_card") {
        return err({
          code: "validation_error",
          message: "Billing settings can only be set on credit card accounts.",
        });
      }
      const closeDay = parsed.data.statementCloseDay !== undefined
        ? parsed.data.statementCloseDay
        : existing.statement_close_day;
      const dueDay = parsed.data.paymentDueDay !== undefined
        ? parsed.data.paymentDueDay
        : existing.payment_due_day;
      const relationship = parsed.data.dueDateRelationship !== undefined
        ? parsed.data.dueDateRelationship
        : existing.due_date_relationship;
      if (
        closeDay != null &&
        dueDay != null &&
        relationship === "same_month" &&
        !isSameMonthCreditCardBillingConfigValid(closeDay, dueDay)
      ) {
        return err({
          code: "validation_error",
          message: "These days cannot produce a payment date after statement close in every month. Choose following month.",
        });
      }
      if ((closeDay == null || dueDay == null) && parsed.data.dueDateRelationship != null) {
        parsed.data.dueDateRelationship = null;
      }
    }
    try {
      const row = await updateAccountRow(ctx.supabase, ctx.userId, accountId, parsed.data);
      return ok(row);
    } catch (e) {
      return err(mapUpdateAccountError(e, identityAccountType));
    }
  },
};

/**
 * Same shape-safe extraction as the other command files' identical
 * `extractErrorMessage` (goals.ts, bills.ts, plans.ts, budgets.ts,
 * imports.ts) -- a real Supabase/Postgres error thrown by `if (error)
 * throw error;` in the infra layer is a plain `{code, details, hint,
 * message}`-SHAPED OBJECT, never a genuine `Error` instance, so
 * `e instanceof Error` alone would silently never match.
 */
function extractErrorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "object" && e !== null && "message" in e && typeof (e as { message: unknown }).message === "string") {
    return (e as { message: string }).message;
  }
  return String(e);
}

/**
 * `public.enforce_account_identity_contract()` (migration
 * 20261226000001) raises plain `invalid_account_identity` when an UPDATE
 * would clear or corrupt an already-complete institution/last4 on a
 * bank/credit_card account. That trigger is intentionally strict --
 * "never silently lose a valid identity" -- and retrying the same request
 * will never succeed, so this is distinguished from every other
 * update_failed cause with its own typed code and a message that tells
 * the user what to actually do, instead of the generic "try again" that
 * previously swallowed it indistinguishably from a transient failure.
 * Every other failure (connection errors, other constraints, auth) falls
 * through to the unchanged generic fallback.
 */
function mapUpdateAccountError(e: unknown, accountType: AccountRow["type"] | undefined): DomainError {
  const msg = extractErrorMessage(e);
  if (msg.includes("invalid_account_identity")) {
    const subject = accountType === "credit_card" ? "card" : "account";
    return {
      code: "invalid_account_identity",
      message: `This ${subject} already has an institution and number ending saved — they can't be cleared, only changed. Enter a valid institution and 4-digit number to update them.`,
    };
  }
  return { code: "update_failed", message: "Couldn't save your changes. Try again." };
}

// ---------------------------------------------------------------------------
// Financial correction commands — each routes through a SECURITY DEFINER RPC
// ---------------------------------------------------------------------------

export interface CorrectAccountBalanceCommandInput extends CorrectAccountBalanceInput {}

export const correctAccountBalance: Command<CorrectAccountBalanceCommandInput, AccountRow> = {
  name: "correctAccountBalance",
  consequential: false,
  async execute(ctx: AuthContext, input: CorrectAccountBalanceCommandInput): Promise<Result<AccountRow>> {
    const parsed = correctAccountBalanceSchema.safeParse(input);
    if (!parsed.success) {
      return err({ code: "validation_error", message: parsed.error.issues[0]?.message ?? "Invalid input." });
    }
    const existing = await getAccountRow(ctx.supabase, ctx.userId, parsed.data.accountId);
    if (!existing) {
      return err({ code: "not_found", message: "That account no longer exists." });
    }
    if (existing.type !== "bank" && existing.type !== "cash") {
      return err({ code: "account_type_not_eligible", message: "Balance correction is only available for bank and cash accounts." });
    }
    try {
      const row = await correctAccountBalanceRow(ctx.supabase, ctx.userId, parsed.data.accountId, parsed.data.balanceMinor);
      return ok(row);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      if (msg.includes("account_type_not_eligible")) {
        return err({ code: "account_type_not_eligible", message: "Balance correction is only available for bank and cash accounts." });
      }
      return err({ code: "update_failed", message: "Couldn't save your changes. Try again." });
    }
  },
};

export interface UpdateCreditUsedCommandInput extends UpdateCreditUsedInput {}

export const updateCreditUsed: Command<UpdateCreditUsedCommandInput, AccountRow> = {
  name: "updateCreditUsed",
  consequential: false,
  async execute(ctx: AuthContext, input: UpdateCreditUsedCommandInput): Promise<Result<AccountRow>> {
    const parsed = updateCreditUsedSchema.safeParse(input);
    if (!parsed.success) {
      return err({ code: "validation_error", message: parsed.error.issues[0]?.message ?? "Invalid input." });
    }
    try {
      const row = await updateCreditUsedRow(ctx.supabase, ctx.userId, parsed.data.accountId, parsed.data.creditUsedMinor);
      return ok(row);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      if (msg.includes("account_type_not_eligible")) {
        return err({ code: "account_type_not_eligible", message: "Credit used correction is only available for credit card accounts." });
      }
      return err({ code: "update_failed", message: "Couldn't save your changes. Try again." });
    }
  },
};

export interface UpdateInvestmentMarketValueCommandInput extends UpdateInvestmentMarketValueInput {}

export const updateInvestmentMarketValue: Command<UpdateInvestmentMarketValueCommandInput, AccountRow> = {
  name: "updateInvestmentMarketValue",
  consequential: false,
  async execute(ctx: AuthContext, input: UpdateInvestmentMarketValueCommandInput): Promise<Result<AccountRow>> {
    const parsed = updateInvestmentMarketValueSchema.safeParse(input);
    if (!parsed.success) {
      return err({ code: "validation_error", message: parsed.error.issues[0]?.message ?? "Invalid input." });
    }
    try {
      const row = await updateInvestmentMarketValueRow(ctx.supabase, ctx.userId, parsed.data.accountId, parsed.data.marketValueMinor);
      return ok(row);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      if (msg.includes("account_type_not_eligible")) {
        return err({ code: "account_type_not_eligible", message: "Market value correction is only available for investment accounts." });
      }
      return err({ code: "update_failed", message: "Couldn't save your changes. Try again." });
    }
  },
};

export interface ArchiveAccountInput {
  accountId: string;
}

/**
 * Non-consequential per api-architecture.md §2's own classification
 * ("archiveAccount (non-destructive metadata)") -- one round-trip, no
 * server-side pending_confirmations row. The CLIENT still renders a
 * confirmation card before ever calling this (confirmation-ui-
 * specification.md §5 lists "Account create/edit/delete" as a
 * ConsequentialActionPreview use case) -- see the reconnaissance note on
 * this exact tension between the two architecture documents.
 */
export const archiveAccount: Command<ArchiveAccountInput, AccountRow> = {
  name: "archiveAccount",
  consequential: false,
  async execute(ctx: AuthContext, input: ArchiveAccountInput): Promise<Result<AccountRow>> {
    if (!input.accountId) {
      return err({ code: "validation_error", message: "Missing account id." });
    }
    // Re-validate ownership/existence explicitly before calling the RPC --
    // defense in depth alongside the RPC's own internal re-check
    // (security-architecture.md §2), and lets us return a clean
    // "not_found" rather than a raw Postgres exception for the common case
    // of a stale/already-gone account id.
    const existing = await getAccountRow(ctx.supabase, ctx.userId, input.accountId);
    if (!existing) {
      return err({ code: "not_found", message: "That account no longer exists." });
    }
    if (existing.is_archived) {
      return ok(existing); // idempotent: already archived is a success, not an error
    }
    // Phase 28 Part 10: archiving is this codebase's only account-removal
    // operation (no deleteAccount exists at all -- see this file's own
    // header comment). The `archive_account` RPC itself has no awareness
    // of goals referencing this account as `funding_account_id`, so this
    // is the one place that relationship can be protected. Rather than
    // silently leaving an active goal pointing at a now-hidden account,
    // or silently reassigning/unlinking it on the user's behalf (the
    // mandate explicitly forbids "silently delete the relationship"),
    // this fails closed with a clear, actionable error -- force the user
    // to change the goal's funding account first, the same "reject with a
    // named reason" pattern used throughout this codebase
    // (account_not_eligible, insufficient_saved_amount, etc.).
    const linkedActiveGoals = (await listGoalsRow(ctx.supabase, ctx.userId, {})).filter(
      (g) => g.funding_account_id === input.accountId && g.status === "active",
    );
    if (linkedActiveGoals.length > 0) {
      const names = linkedActiveGoals.map((g) => g.name).join(", ");
      return err({
        code: "account_linked_to_goals",
        message: `This account funds ${linkedActiveGoals.length === 1 ? "a goal" : "goals"} (${names}). Change ${linkedActiveGoals.length === 1 ? "its" : "their"} funding account before archiving this one.`,
      });
    }
    try {
      const row = await callArchiveAccount(ctx.supabase, ctx.userId, input.accountId);
      return ok(row);
    } catch {
      return err({ code: "archive_failed", message: "Couldn't archive the account. Try again." });
    }
  },
};
