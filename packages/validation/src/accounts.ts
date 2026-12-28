import { z } from "zod";

// Card network values mirrored from domain-core's CARD_NETWORKS.
// Keep in sync with cardProducts.ts when adding/removing network IDs.
const CARD_NETWORK_VALUES = [
  "visa", "mastercard", "amex", "discover", "diners",
  "jcb", "unionpay", "rupay", "interac", "eftpos",
  "cartes_bancaires", "elo", "nets", "other",
] as const;

/**
 * Account validation (database-architecture.md's `accounts` table +
 * domain-architecture.md §3). `account_type` is the DB enum verbatim --
 * bank | cash | credit_card | investment -- no invented subtypes (Phase 7
 * §3: bank "Savings/Current" and investment "Mutual Funds/Stocks/…" have
 * no schema column and are deliberately not implemented; DD-10 stays
 * unresolved, documented, not silently picked).
 */

export const ACCOUNT_TYPES = ["bank", "cash", "credit_card", "investment", "epfo"] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

const nameSchema = z.string().trim().min(1, "Enter a name.").max(80, "Name is too long.");
const currencySchema = z
  .string()
  .length(3)
  .regex(/^[A-Z]{3}$/, "Currency must be a 3-letter ISO 4217 code.");

// Money fields are entered by the user as whole-rupee input then converted
// to minor units before validation (same pattern as onboarding's income
// field) -- validated here as already-integer minor units, matching
// Money's own domain-core invariant (never floating point).
const minorUnitsSchema = z
  .number()
  .int("Amount must be a whole number of minor units.")
  .max(1_000_000_000_000, "That amount is too large.");

const nonNegativeMinorUnitsSchema = minorUnitsSchema.nonnegative("Amount can't be negative.");

// Named per-type variants -- exported individually so the UI's segmented
// tabs (SP-235: one shared component, 4 tabs, genuinely different fields
// per tab) can each own a small, simple form/resolver instead of fighting
// react-hook-form against one discriminated-union schema.
const institutionSchema = z
  .string()
  .trim()
  .min(1, "Enter the institution name.")
  .max(100, "Institution name is too long.");

const last4Schema = z
  .string()
  .regex(/^[0-9]{4}$/, "Enter exactly 4 digits (numbers only, no spaces).");

export const createBankAccountSchema = z.object({
  type: z.literal("bank"),
  name: nameSchema,
  currency: currencySchema,
  balanceMinor: minorUnitsSchema, // bank balances may legitimately be negative (overdraft)
  institution: institutionSchema,
  last4: last4Schema,
});
export const createCashAccountSchema = z.object({
  type: z.literal("cash"),
  name: nameSchema,
  currency: currencySchema,
  balanceMinor: nonNegativeMinorUnitsSchema,
});
// Billing day fields use the payment_day_rule convention: 1-31 = day of
// month (resolved to month-end when that date does not exist), 32 = last day.
const billingDaySchema = z
  .number()
  .int()
  .min(1, "Must be between 1 and 32.")
  .max(32, "Must be between 1 and 32.")
  .nullable()
  .optional();
export const creditCardDueDateRelationshipSchema = z.enum(["same_month", "following_month"]);
const dueDateRelationshipSchema = creditCardDueDateRelationshipSchema.nullable().optional();

const cardNetworkSchema = z.enum(CARD_NETWORK_VALUES, {
  error: "Select a card network.",
});
export { cardNetworkSchema };
export type CardNetworkValue = z.infer<typeof cardNetworkSchema>;

export const createCreditCardAccountSchema = z.object({
  type: z.literal("credit_card"),
  name: nameSchema,
  currency: currencySchema,
  creditLimitMinor: nonNegativeMinorUnitsSchema,
  creditUsedMinor: nonNegativeMinorUnitsSchema,
  statementCloseDay: billingDaySchema,
  paymentDueDay: billingDaySchema,
  dueDateRelationship: dueDateRelationshipSchema,
  institution: institutionSchema,
  last4: last4Schema,
  cardNetwork: cardNetworkSchema,
});
export const createInvestmentAccountSchema = z.object({
  type: z.literal("investment"),
  name: nameSchema,
  currency: currencySchema,
  marketValueMinor: nonNegativeMinorUnitsSchema,
});

/**
 * Discriminated union on `type` -- each variant only accepts the fields
 * the check constraints require/forbid for that type
 * (database-architecture.md's `accounts_credit_fields_*`/
 * `accounts_market_value_*` constraints). This is what the application
 * command actually validates against; the UI submits into whichever named
 * variant matches the active tab.
 */
export const createAccountSchema = z.discriminatedUnion("type", [
  createBankAccountSchema,
  createCashAccountSchema,
  createCreditCardAccountSchema,
  createInvestmentAccountSchema,
]);
export type CreateAccountInput = z.infer<typeof createAccountSchema>;

/**
 * Update is intentionally narrower than create: only `name` and the
 * type-appropriate value field are editable. `type` and `currency` are not
 * -- changing an account's fundamental type or currency post-creation is
 * unspecified behavior (Phase 7 §7's "document as an implementation
 * decision instead of silently inventing a policy"); the safe, minimal
 * choice is not to allow it rather than guess a migration/conversion rule.
 */
/**
 * Metadata-only: financial fields removed (security baseline H migration 20261215000003).
 * Balance, credit-used, credit-limit, and market-value corrections go through
 * dedicated SECURITY DEFINER RPCs, not through this update path.
 */
export const updateAccountSchema = z.object({
  name: nameSchema.optional(),
  statementCloseDay: billingDaySchema,
  paymentDueDay: billingDaySchema,
  dueDateRelationship: dueDateRelationshipSchema,
  // null = explicit clear (user removed an existing value); undefined = field not sent (unchanged)
  institution: institutionSchema.nullable().optional(),
  last4: last4Schema.nullable().optional(),
  cardNetwork: cardNetworkSchema.nullable().optional(),
});
export type UpdateAccountInput = z.infer<typeof updateAccountSchema>;

/**
 * Shared Credit Facility wizard: a single new physical card's input
 * (`createCreditRelationshipWithNewCards`'s `NewPhysicalCardInput`).
 * Reuses `institutionSchema`/`last4Schema` so every path that creates a
 * card-bearing account enforces the identity rule identically. This is
 * the single source of truth both the command and the wizard's
 * client-side validation import -- do not re-implement these rules.
 *
 * `outstandingMinor` is deliberately NOT `minorUnitsSchema`: the opening
 * outstanding is a user assertion of existing card debt, not a new
 * balance, and has always allowed the full safe-integer range
 * (`Number.isSafeInteger`), not the 1e12 cap other minor-unit fields use.
 * `z.number().safe()` reproduces that existing bound exactly.
 */
const sharedFacilityCardOutstandingSchema = z
  .number()
  .safe("Amount must be a whole number of minor units within the safe integer range.")
  .nonnegative("Amount can't be negative.");

export const sharedFacilityCardSchema = z.object({
  name: nameSchema,
  outstandingMinor: sharedFacilityCardOutstandingSchema,
  statementCloseDay: billingDaySchema,
  paymentDueDay: billingDaySchema,
  dueDateRelationship: dueDateRelationshipSchema,
  institution: institutionSchema,
  last4: last4Schema,
  cardNetwork: cardNetworkSchema,
});
export type SharedFacilityCardInput = z.infer<typeof sharedFacilityCardSchema>;

export const correctAccountBalanceSchema = z.object({
  accountId: z.string().uuid(),
  balanceMinor: minorUnitsSchema,
});
export type CorrectAccountBalanceInput = z.infer<typeof correctAccountBalanceSchema>;

export const updateCreditUsedSchema = z.object({
  accountId: z.string().uuid(),
  creditUsedMinor: nonNegativeMinorUnitsSchema,
});
export type UpdateCreditUsedInput = z.infer<typeof updateCreditUsedSchema>;

export const updateInvestmentMarketValueSchema = z.object({
  accountId: z.string().uuid(),
  marketValueMinor: nonNegativeMinorUnitsSchema,
});
export type UpdateInvestmentMarketValueInput = z.infer<typeof updateInvestmentMarketValueSchema>;
