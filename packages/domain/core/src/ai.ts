/**
 * Pure AI-context helpers (Phase 16). Zero I/O, zero Supabase, zero
 * provider SDK -- matches the domain-core purity rule enforced everywhere
 * else in this package.
 *
 * `redactFinancialSnapshot`/`redactAiContext` implement the LOCKED Phase 16
 * decision #1 (narrow Spensa-side Privacy Mode mitigation): when
 * `privacyModeEnabled` is true, every monetary figure is replaced with an
 * explicit `{ private: true }` marker *before* the context is ever handed
 * to a provider adapter -- this is a pure, synchronous transformation
 * applied to an already-assembled context object, not a UI concern and not
 * a fix to the broader Phase 14 server-side-masking-boundary gap (that
 * remains untouched, tracked separately). The provider never receives a
 * real number to redact after the fact; it never receives one at all.
 */

export interface PrivateAmount {
  private: true;
}

export type MaybePrivateAmount = { amountMinor: number; currency: string } | PrivateAmount;

function redactAmount(amount: { amountMinor: number; currency: string }, masked: boolean): MaybePrivateAmount {
  return masked ? { private: true } : amount;
}

/**
 * A ratio (e.g. credit utilization) is not itself a currency figure, but
 * it is DERIVED from two monetary ones -- redacted the same way under
 * Privacy Mode so a precise utilization percentage can never be used to
 * back-infer an approximate limit/used figure the user asked to keep
 * private (Spensa Spec v1.0 Correction Pass §1: "all credit monetary
 * values must pass through the same Spensa redaction boundary").
 */
export type MaybePrivateRatio = number | PrivateAmount;

function redactRatio(ratio: number | null, masked: boolean): MaybePrivateRatio | null {
  if (ratio === null) return null;
  return masked ? { private: true } : ratio;
}

/**
 * `used / limit`, safe against `limit === 0` (a $0-limit card, or a
 * not-yet-configured one) -- returns `null` rather than `Infinity`/`NaN`,
 * which the caller must treat as "utilization unknown," never as 0%.
 */
export function calculateCreditUtilization(usedMinor: number, limitMinor: number): number | null {
  if (limitMinor <= 0) return null;
  return usedMinor / limitMinor;
}

/**
 * Discriminated by `type` so each account variant only carries the fields
 * that are actually authoritative for it (database-architecture.md §3:
 * `balanceMinor` is authoritative for bank/cash ONLY; `credit_card` rows
 * use `creditLimitMinor` plus the shared card-debt/credit projection instead
 * -- never `balanceMinor`,
 * which Spensa's tool layer was incorrectly reading for credit cards
 * before this correction pass). Credit-card summaries carry the complete
 * shared accounting projection. `spendable` is a literal, structural flag
 * (not a comment) so nothing downstream can accidentally treat a credit or
 * investment figure as spendable cash by forgetting to check `type`.
 */
export type AiAccountSummaryInput =
  | { id: string; name: string; type: "bank" | "cash"; currency: string; spendable: true; balanceMinor: number }
  | {
      id: string; name: string; type: "credit_card"; currency: string; spendable: false;
      creditLimitMinor: number;
      cardDebtMinor: number;
      issuerCreditBalanceMinor: number;
      cashAdvancePoolMinor: number;
      availableCreditMinor: number;
      utilizationPercent: number;
    }
  | { id: string; name: string; type: "investment"; currency: string; spendable: false; marketValueMinor: number }
  // EPFO is NOT spendable cash. The totalMinor + components breakdown is
  // derived from the EPFO ledger (see domain-core/epfo/getEpfoBalance),
  // never from accounts.market_value_minor (which stays NULL for EPFO).
  // Spensa must present EPFO explicitly as wealth, never bucket it with
  // bank/cash balance -- the `spendable: false` discriminator is what
  // enforces that in the system prompt.
  | {
      id: string;
      name: string;
      type: "epfo";
      currency: string;
      spendable: false;
      totalMinor: number;
      components: {
        employeeEpfMinor: number;
        employerEpfMinor: number;
        interestMinor: number;
        epsMinor: number;
        openingBalanceMinor: number;
        adjustmentsMinor: number;
      };
    };

export type AiAccountSummaryRedacted =
  | { id: string; name: string; type: "bank" | "cash"; currency: string; spendable: true; balance: MaybePrivateAmount }
  | {
      id: string;
      name: string;
      type: "credit_card";
      currency: string;
      spendable: false;
       creditLimit: MaybePrivateAmount;
       creditUsed: MaybePrivateAmount;
       issuerCreditBalance: MaybePrivateAmount;
       cashAdvancePool: MaybePrivateAmount;
      availableCredit: MaybePrivateAmount;
      creditUtilization: MaybePrivateRatio | null;
    }
  | { id: string; name: string; type: "investment"; currency: string; spendable: false; marketValue: MaybePrivateAmount }
  | {
      id: string;
      name: string;
      type: "epfo";
      currency: string;
      spendable: false;
      total: MaybePrivateAmount;
      employeeEpf: MaybePrivateAmount;
      employerEpf: MaybePrivateAmount;
      interest: MaybePrivateAmount;
      eps: MaybePrivateAmount;
      openingBalance: MaybePrivateAmount;
      adjustments: MaybePrivateAmount;
    };

function redactAccountSummary(a: AiAccountSummaryInput, masked: boolean): AiAccountSummaryRedacted {
  if (a.type === "credit_card") {
    return {
      id: a.id,
      name: a.name,
      type: a.type,
      currency: a.currency,
      spendable: false,
      creditLimit: redactAmount({ amountMinor: a.creditLimitMinor, currency: a.currency }, masked),
       creditUsed: redactAmount({ amountMinor: a.cardDebtMinor, currency: a.currency }, masked),
       issuerCreditBalance: redactAmount({ amountMinor: a.issuerCreditBalanceMinor, currency: a.currency }, masked),
       cashAdvancePool: redactAmount({ amountMinor: a.cashAdvancePoolMinor, currency: a.currency }, masked),
       availableCredit: redactAmount({ amountMinor: a.availableCreditMinor, currency: a.currency }, masked),
       creditUtilization: redactRatio(a.utilizationPercent / 100, masked),
    };
  }
  if (a.type === "investment") {
    return {
      id: a.id,
      name: a.name,
      type: a.type,
      currency: a.currency,
      spendable: false,
      marketValue: redactAmount({ amountMinor: a.marketValueMinor, currency: a.currency }, masked),
    };
  }
  if (a.type === "epfo") {
    const r = (minor: number) => redactAmount({ amountMinor: minor, currency: a.currency }, masked);
    return {
      id: a.id,
      name: a.name,
      type: a.type,
      currency: a.currency,
      spendable: false,
      total: r(a.totalMinor),
      employeeEpf: r(a.components.employeeEpfMinor),
      employerEpf: r(a.components.employerEpfMinor),
      interest: r(a.components.interestMinor),
      eps: r(a.components.epsMinor),
      openingBalance: r(a.components.openingBalanceMinor),
      adjustments: r(a.components.adjustmentsMinor),
    };
  }
  return {
    id: a.id,
    name: a.name,
    type: a.type,
    currency: a.currency,
    spendable: true,
    balance: redactAmount({ amountMinor: a.balanceMinor, currency: a.currency }, masked),
  };
}

export interface AiFinancialSnapshotInput {
  safeToSpend: {
    state: string;
    amountMinor: number;
    currency: string;
    /**
     * Phase 28 PRODUCT DECISION OVERRIDE: the owned-money (Bank+Cash) vs.
     * borrowed-capacity (Credit Card available credit) composition of
     * `amountMinor`, both optional so a pre-Phase-28 caller (or a test)
     * omitting them still produces a valid snapshot. When present, Spensa
     * must use these to avoid describing the total as "cash in your
     * accounts" -- see context.ts's own instructions to the model.
     */
    ownedSpendableMinor?: number;
    creditAvailableMinor?: number;
    /** Reserved from bank/cash accounts for credit-card outstanding balances (card payment sources). Zero when none configured. */
    cardPaymentReservedMinor?: number;
    /** Amount reserved from Safe-to-Spend for active goal contribution plans. Zero when no goals are reserved. */
    goalReservedMinor?: number;
    /** Remaining budget for the current period. Null when no budget is configured. */
    budgetRemainingMinor?: number | null;
    /** Total of upcoming bills due within the next 30 days. Zero when none. */
    upcomingBillsMinor?: number;
    /** Sum of reserved_minor across upcoming planned_commitment_occurrences. Zero when no planned commitments exist. */
    commitmentReservedMinor?: number;
  };
  accounts: AiAccountSummaryInput[];
}

export interface AiFinancialSnapshotRedacted {
  safeToSpend: { state: string; amount: MaybePrivateAmount; ownedSpendable?: MaybePrivateAmount; creditAvailable?: MaybePrivateAmount; cardPaymentReserved?: MaybePrivateAmount; commitmentReserved?: MaybePrivateAmount };
  accounts: AiAccountSummaryRedacted[];
}

export function redactFinancialSnapshot(
  input: AiFinancialSnapshotInput,
  privacyModeEnabled: boolean,
): AiFinancialSnapshotRedacted {
  const currency = input.safeToSpend.currency;
  return {
    safeToSpend: {
      state: input.safeToSpend.state,
      amount: redactAmount({ amountMinor: input.safeToSpend.amountMinor, currency }, privacyModeEnabled),
      ...(input.safeToSpend.ownedSpendableMinor !== undefined
        ? { ownedSpendable: redactAmount({ amountMinor: input.safeToSpend.ownedSpendableMinor, currency }, privacyModeEnabled) }
        : {}),
      ...(input.safeToSpend.creditAvailableMinor !== undefined
        ? { creditAvailable: redactAmount({ amountMinor: input.safeToSpend.creditAvailableMinor, currency }, privacyModeEnabled) }
        : {}),
      ...(input.safeToSpend.cardPaymentReservedMinor !== undefined
        ? { cardPaymentReserved: redactAmount({ amountMinor: input.safeToSpend.cardPaymentReservedMinor, currency }, privacyModeEnabled) }
        : {}),
      ...(input.safeToSpend.commitmentReservedMinor !== undefined
        ? { commitmentReserved: redactAmount({ amountMinor: input.safeToSpend.commitmentReservedMinor, currency }, privacyModeEnabled) }
        : {}),
    },
    accounts: input.accounts.map((a) => redactAccountSummary(a, privacyModeEnabled)),
  };
}

export interface AiBudgetSummaryInput {
  id: string;
  categoryName: string;
  limitMinor: number;
  spentMinor: number;
  currency: string;
}

export interface AiBudgetSummaryRedacted {
  id: string;
  categoryName: string;
  limit: MaybePrivateAmount;
  spent: MaybePrivateAmount;
  currency: string;
}

export function redactBudgetSummaries(input: AiBudgetSummaryInput[], privacyModeEnabled: boolean): AiBudgetSummaryRedacted[] {
  return input.map((b) => ({
    id: b.id,
    categoryName: b.categoryName,
    limit: redactAmount({ amountMinor: b.limitMinor, currency: b.currency }, privacyModeEnabled),
    spent: redactAmount({ amountMinor: b.spentMinor, currency: b.currency }, privacyModeEnabled),
    currency: b.currency,
  }));
}

export interface AiGoalSummaryInput {
  id: string;
  name: string;
  targetAmountMinor: number;
  savedAmountMinor: number;
  currency: string;
}

export interface AiGoalSummaryRedacted {
  id: string;
  name: string;
  targetAmount: MaybePrivateAmount;
  savedAmount: MaybePrivateAmount;
  currency: string;
}

export function redactGoalSummaries(input: AiGoalSummaryInput[], privacyModeEnabled: boolean): AiGoalSummaryRedacted[] {
  return input.map((g) => ({
    id: g.id,
    name: g.name,
    targetAmount: redactAmount({ amountMinor: g.targetAmountMinor, currency: g.currency }, privacyModeEnabled),
    savedAmount: redactAmount({ amountMinor: g.savedAmountMinor, currency: g.currency }, privacyModeEnabled),
    currency: g.currency,
  }));
}

export interface AiBillSummaryInput {
  id: string;
  merchant: string;
  expectedAmountMinor: number | null;
  currency: string;
  expectedDate: string;
  /** Distinguishes a CC payment obligation from a recurring bill prediction. */
  kind?: "recurring_bill" | "credit_card_payment";
}

export interface AiBillSummaryRedacted {
  id: string;
  merchant: string;
  expectedAmount: MaybePrivateAmount | null;
  currency: string;
  expectedDate: string;
  kind?: "recurring_bill" | "credit_card_payment";
}

export function redactBillSummaries(input: AiBillSummaryInput[], privacyModeEnabled: boolean): AiBillSummaryRedacted[] {
  return input.map((b) => ({
    id: b.id,
    merchant: b.merchant,
    expectedAmount:
      b.expectedAmountMinor === null ? null : redactAmount({ amountMinor: b.expectedAmountMinor, currency: b.currency }, privacyModeEnabled),
    currency: b.currency,
    expectedDate: b.expectedDate,
    ...(b.kind !== undefined ? { kind: b.kind } : {}),
  }));
}

export interface AiCashFlowSummaryInput {
  incomeMinor: number;
  expenseMinor: number;
  netMinor: number;
  currency: string;
}

export interface AiCashFlowSummaryRedacted {
  income: MaybePrivateAmount;
  expense: MaybePrivateAmount;
  net: MaybePrivateAmount;
  currency: string;
}

export function redactCashFlowSummary(input: AiCashFlowSummaryInput, privacyModeEnabled: boolean): AiCashFlowSummaryRedacted {
  return {
    income: redactAmount({ amountMinor: input.incomeMinor, currency: input.currency }, privacyModeEnabled),
    expense: redactAmount({ amountMinor: input.expenseMinor, currency: input.currency }, privacyModeEnabled),
    net: redactAmount({ amountMinor: input.netMinor, currency: input.currency }, privacyModeEnabled),
    currency: input.currency,
  };
}

/**
 * Section 6a proposal previews are shown to the user in
 * ConsequentialActionPreview (real figures, since the user is the account
 * owner viewing their own screen) -- but if a preview's summary text is
 * ever echoed back into a provider-bound message (e.g. Spensa restating
 * "I've proposed a ₹500 expense"), that restatement must respect the same
 * redaction. This helper produces a redacted, provider-safe restatement of
 * an amount for exactly that purpose -- never used for the UI-facing
 * preview itself, only for what crosses into a provider message.
 */
export function describeAmountForProvider(amountMinor: number, currency: string, privacyModeEnabled: boolean): string {
  if (privacyModeEnabled) return "an amount the user has chosen to keep private";
  const major = (amountMinor / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 });
  return `${currency} ${major}`;
}

/**
 * Phase 27 -- deterministic, defense-in-depth redaction for Spensa's OWN
 * free-form generated text, applied server-side right before that text is
 * streamed to the client or persisted to `ai_messages`.
 *
 * Every structured input the model receives (AiContext, every read tool's
 * result -- see `redactFinancialSnapshot`/`redactBudgetSummaries`/etc.
 * above) is already redacted before it ever reaches the model, so the
 * model has no REAL figure of the app's own data to leak in the first
 * place. But the model's generated prose is not itself a structured
 * field -- nothing upstream can guarantee it never contains a currency
 * figure (the model could echo/paraphrase a number the user themselves
 * typed, or otherwise synthesize one in free text) -- so relying on the
 * system prompt alone to ask it not to ("please don't reveal exact
 * amounts") is not a real guarantee. This is that guarantee: a plain
 * regex pass over the actual output text.
 *
 * Deliberately narrow in scope -- matches only an amount DIRECTLY ADJACENT to a
 * recognized currency marker: a symbol (₹ $ € £ ¥ and a few others), "Rs"/
 * "Rs.", or a currency code (the product's supported INR/USD/EUR/GBP/JPY/
 * KWD/BHD plus a handful of common others), case-insensitive; after the
 * number only, also a currency word ("rupees", "dollars", "euros", "yen",
 * "dinars"). The marker may come BEFORE ("₹1,00,000", "USD 73,421") or AFTER
 * ("73,421 USD", "1 00 000 INR", "73,421 rupees") the number. Marker and figure
 * may be separated by bounded whitespace (up to 2 before, 3 after; a newline or
 * tab counts). The number may be plain, comma-grouped (international or Indian
 * lakh style), space-grouped
 * (regular, no-break or thin spaces), apostrophe-grouped or dot-grouped
 * (European), with an optional decimal part; a leading minus sign is also
 * consumed. "pound(s)" is deliberately NOT a currency word (weight
 * ambiguity); GBP is covered by "£" and "GBP". It does NOT attempt to redact
 * a bare number "in financial context" with no currency marker at all --
 * reliably telling a financial bare number apart from a year, an ID, a
 * percentage, or a date is not something a deterministic pass can do safely,
 * and getting that wrong would violate the very same requirement (never
 * redact a year/ID/percentage/date) this function exists to uphold. That is
 * a deliberate, disclosed scope boundary, not an oversight.
 */

const GROUP_SPACE = "[ \\u00A0\\u202F\\u2009]";
/**
 * Maximum number of grouped digits consumed by one match. A real figure has a
 * handful of groups; capping them keeps scanning linear on adversarial input
 * (a long run of space-separated 3-digit groups would otherwise be rescanned
 * from every starting position). The cap is far above any real amount
 * (> 10^19 minor units). Known limit: a space-grouped figure with more than
 * this many groups could be masked only partially.
 */
const MAX_AMOUNT_GROUPS = 10;
const CURRENCY_SYMBOLS = "₹$€£¥₩₽₺₫฿₱₦₪";
const CURRENCY_CODES = "INR|USD|EUR|GBP|JPY|KWD|BHD|AUD|CAD|SGD|AED|CHF|CNY|HKD|NZD|SAR|ZAR";
/**
 * The digits of a figure. Greedy so that no digit of a grouped figure is left
 * behind: plain digits, `,`/`'`/`.`-joined groups (73,421 / 1,00,000.50 /
 * 1.234.567,89), 3-digit space groups (73 421), and Indian 2-digit space
 * groups that end in a 3-digit group (1 00 000). A 2-digit space group is only
 * consumed when another group follows, so "₹500 12 transactions" keeps "12".
 */
const AMOUNT_SOURCE =
  `\\d+(?:[,'’.]\\d+|${GROUP_SPACE}\\d{3}(?!\\d)|${GROUP_SPACE}\\d{2}(?=${GROUP_SPACE}\\d{2,3}(?!\\d))){0,${MAX_AMOUNT_GROUPS}}`;
// "INR" keeps its original (boundary-less) form so "INR45,000" still matches.
const PREFIX_MARKER_SOURCE = `₹|\\bRs\\.?|INR|[${CURRENCY_SYMBOLS}]|\\b(?:${CURRENCY_CODES}|KD|BD)`;
const POSTFIX_MARKER_SOURCE =
  `[${CURRENCY_SYMBOLS}]|\\bRs\\.?|\\b(?:${CURRENCY_CODES}|KD|BD)\\b|\\b(?:rupees?|dollars?|euros?|yen|dinars?)\\b`;

const PREFIXED_AMOUNT = new RegExp(`-?(${PREFIX_MARKER_SOURCE})\\s{0,2}-?${AMOUNT_SOURCE}`, "gi");
// The look-behind anchors a postfix match to the start of a digit run, so a
// long digit string is scanned once rather than once per start position.
const POSTFIXED_AMOUNT = new RegExp(`(?<![\\d.,'’])-?${AMOUNT_SOURCE}(\\s{0,3})(${POSTFIX_MARKER_SOURCE})`, "gi");

// UUIDs must survive currency redaction. "BD" and "bd" in PREFIX_MARKER_SOURCE
// (Bahraini Dinar, case-insensitive) would otherwise corrupt hex UUID segments
// like -bd86- into -bd*-. Replace UUIDs with stable placeholders first.
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

export function redactFinancialText(text: string, privacyModeEnabled: boolean): string {
  if (!privacyModeEnabled) return text;
  const saved: string[] = [];
  const guarded = text.replace(UUID_RE, (m) => { saved.push(m); return `\x00${saved.length - 1}\x00`; });
  const redacted = guarded
    .replace(PREFIXED_AMOUNT, (_match, marker: string) => `${marker}*`)
    .replace(POSTFIXED_AMOUNT, (_match, gap: string, marker: string) => `*${gap}${marker}`);
  return redacted.replace(/\x00(\d+)\x00/g, (_, i) => saved[Number(i)]!);
}

/**
 * True when the WHOLE string is a formatted (grouped) number with no currency
 * marker: "73,421", "1,00,000.50", "12 345,67", "73'421", "1.234.567,89" or
 * the parenthesised-negative form "(1,234.56)". Used for structured string
 * leaves (tool results / AiContext) whose KEY is not recognised as financial:
 * a thousands-grouped numeral is overwhelmingly a formatted amount, whereas a
 * bare "73421", a decimal such as "3.14", a date, a time or an ID is not
 * matched and is left alone (see the scope boundary above). Pure; no I/O.
 */
const GROUPED_NUMBER_ONLY = new RegExp(
  `^[-+]?\\d{1,3}(?:(?:[,'’]|${GROUP_SPACE})\\d{3}|,\\d{2}(?=,\\d{2,3}(?!\\d))|${GROUP_SPACE}\\d{2}(?=${GROUP_SPACE}\\d{2,3}(?!\\d)))+(?:[.,]\\d+)?$`,
);
const EUROPEAN_GROUPED_NUMBER_ONLY = /^[-+]?\d{1,3}(?:\.\d{3})+,\d+$/;

export function isGroupedNumberString(text: string): boolean {
  let t = text.trim();
  if (t.startsWith("(") && t.endsWith(")")) t = t.slice(1, -1).trim();
  return GROUPED_NUMBER_ONLY.test(t) || EUROPEAN_GROUPED_NUMBER_ONLY.test(t);
}

/** Safety limits (Phase 16 §14 -- implementation-defined, not source-specified; kept isolated and named so they're easy to find/tune). */
export const MAX_TOOL_CALL_DEPTH = 6;
export const MAX_CONTEXT_MESSAGE_COUNT = 40;
export const MAX_MESSAGE_LENGTH_CHARS = 8000;
