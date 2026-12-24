/**
 * Synthetic Gmail Review candidates shared by the Gmail Review e2e specs.
 * Merchants/senders are stored lower-case, exactly like the real persister stores them.
 * Every value here is fabricated test data — none of it is real customer or Gmail content.
 */
import type { CandidateSeed } from "./gmail-review";

/** ₹1,234.56 expense (minor units 123456) — the canonical value used by the privacy / tamper assertions. */
export const EXPENSE: CandidateSeed = {
  key: "exp",
  direction: "expense",
  amountMinor: 123456,
  date: "2026-12-11",
  merchant: "asrin store",
  sender: "alerts@hdfcbank.net",
  referenceId: "UTR998877",
  confidence: 0.91,
  account: "bank",
};

/** ₹50,000.00 income dated on a year boundary (1 Jan) — checks the IST-midnight expansion across the year. */
export const INCOME: CandidateSeed = {
  key: "inc",
  direction: "income",
  amountMinor: 5000000,
  date: "2026-01-01",
  merchant: "acme payroll",
  sender: "payroll@acme.example",
  referenceId: "SAL-2026-01",
  confidence: 0.85,
  account: "bank",
};

/** A repayment-style transfer: reviewable but never acceptable as income/expense. */
export const TRANSFER: CandidateSeed = {
  key: "trf",
  direction: "transfer",
  amountMinor: 250000,
  date: "2026-12-05",
  merchant: "credit card payment",
  sender: "cards@icicibank.example",
  referenceId: "CCPAY-5521",
  confidence: 0.7,
  account: "bank",
};

/** Direction not determined, account match required, with real extractor warning codes and uncertainty states. */
export const UNKNOWN: CandidateSeed = {
  key: "unk",
  direction: null,
  amountMinor: 9900,
  date: "2026-12-06",
  merchant: "mystery vendor",
  sender: "noreply@vendor.example",
  confidence: 0.45,
  accountMatchRequired: true,
  warnings: ["direction_conflicting", "ambiguous_event_unresolved", "timezone_assumed_ist"],
  uncertainty: { amount: "ambiguous", occurredAt: "inferred", descriptor: "weak" },
};

/** No amount and no date were extracted — the customer must supply both. */
export const NOAMOUNT: CandidateSeed = {
  key: "noamt",
  direction: "expense",
  amountMinor: null,
  date: null,
  merchant: "no amount shop",
  sender: "statements@bank.example",
  confidence: 0.6,
  warnings: ["conflicting_transaction_amounts", "ambiguous_numeric_date"],
};

/** $19.99 — classic float trap (19.99 * 100 = 1998.9999…); only a USD account is eligible. */
export const USD_C: CandidateSeed = {
  key: "usd",
  direction: "expense",
  amountMinor: 1999,
  currency: "USD",
  date: "2026-12-07",
  merchant: "usd vendor",
  sender: "billing@saas.example",
  confidence: 0.88,
  account: "usd",
};

/** ¥1,500 — zero-decimal currency, with no eligible account in the seeded set. */
export const JPY_C: CandidateSeed = {
  key: "jpy",
  direction: "expense",
  amountMinor: 1500,
  currency: "JPY",
  date: "2026-12-08",
  merchant: "tokyo store",
  sender: "jp@store.example",
  confidence: 0.8,
};

/** ₹12,34,567.89 — checks Indian digit grouping at lakh/crore scale. */
export const LARGE: CandidateSeed = {
  key: "big",
  direction: "income",
  amountMinor: 123456789,
  date: "2026-12-09",
  merchant: "big payout",
  sender: "payouts@bigco.example",
  confidence: 0.83,
  account: "bank",
};

/** Long merchant + sender to exercise truncation / wrapping at 375px. */
export const LONG: CandidateSeed = {
  key: "long",
  direction: "expense",
  amountMinor: 4550,
  date: "2026-12-10",
  merchant: "the extraordinarily long merchant name private limited incorporated worldwide services",
  sender: "a-very-long-sender-address-for-testing-truncation@extremely-long-domain-name-example.org",
  confidence: 0.77,
  account: "bank",
};

/** Currency written in lower case: tolerated and normalised for display. */
export const LOWERCASE_CURRENCY: CandidateSeed = {
  key: "lc",
  direction: "expense",
  amountMinor: 77700,
  currency: "inr",
  date: "2026-12-12",
  merchant: "lower case currency shop",
  sender: "x@lc.example",
  confidence: 0.82,
  account: "bank",
};

/** Currency unreadable (truncated char(3)): the amount is withheld, the row stays reviewable and dismissable. */
export const BROKEN_CURRENCY: CandidateSeed = {
  key: "broken",
  direction: "expense",
  amountMinor: 88800,
  currency: "IN ",
  date: "2026-12-13",
  merchant: "broken currency shop",
  sender: "x@broken.example",
  confidence: 0.82,
  account: "bank",
};

/** Strings that must never reach a Privacy-Mode browser (and, for the last group, never any browser). */
export const PROTECTED_WHEN_MASKED: Record<string, string> = {
  expenseAmountMinor: "123456",
  expenseAmountMajor: "1234.56",
  expenseAmountFormatted: "1,234.56",
  expenseMerchant: "asrin store",
  expenseSender: "hdfcbank.net",
  expenseSenderLocal: "alerts@",
  expenseReference: "UTR998877",
  incomeAmountMinor: "5000000",
  incomeAmountFormatted: "50,000",
  incomeMerchant: "acme payroll",
  incomeSender: "payroll@acme.example",
  incomeReference: "SAL-2026-01",
};

/** Gmail provenance that must never reach any browser, masked or not. */
export const NEVER_EXPOSED: Record<string, string> = {
  subject: "SECRET-SUBJECT",
  gmailMessageId: "qa-msg-",
  gmailThreadId: "qa-thr-",
  receivedAt: "2026-12-20T09:30",
};
