/**
 * Exact money parsing for email evidence.
 *
 * Decimal strings are converted to integer minor units with bigint string
 * arithmetic only — never parseFloat/Number for money. All supported
 * currencies use 2 minor digits; a currency with different precision is
 * reported as unsupported rather than silently misinterpreted.
 */

import { Money, InvalidMoneyError, CurrencyMismatchError } from "../Money.js";
import type { AmountEvidence } from "./types.js";

const SUPPORTED_CURRENCIES = new Set(["INR", "USD", "EUR"]);

const CURRENCY_TOKENS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(?:₹|rs\.?)$/i, "INR"],
  [/^inr$/i, "INR"],
  [/^(?:\$|usd)$/i, "USD"],
  [/^(?:€|eur)$/i, "EUR"],
];

export interface ParsedAmount {
  readonly evidence: AmountEvidence;
  readonly raw: string;
  readonly index: number;
  /** Role inferred from nearby labels. */
  readonly role: "transaction" | "snapshot" | "unknown";
}

/** Converts a decimal amount string (e.g. "1,234.5") to minor units. */
export function decimalToMinorUnits(decimal: string): bigint | null {
  const cleaned = decimal.replace(/,/g, "").trim();
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!match) return null;
  const whole = match[1]!;
  const fraction = (match[2] ?? "").padEnd(2, "0");
  return BigInt(whole) * 100n + BigInt(fraction === "" ? "0" : fraction);
}

function currencyFromToken(token: string): string | null {
  for (const [pattern, code] of CURRENCY_TOKENS) {
    if (pattern.test(token.trim())) return code;
  }
  return null;
}

/**
 * Finds every currency-marked amount in the text.
 * Only amounts with an explicit currency marker are captured, so bare
 * numbers (references, dates, OTPs, card digits) are never misread as money.
 */
export function findAmounts(text: string): ParsedAmount[] {
  const results: ParsedAmount[] = [];
  // Prefix form:  ₹1,234.56 | INR 85 | Rs. 20 | $25
  // The trailing lookaheads reject a partial match of a malformed amount
  // (e.g. "Rs. 1.234" must not silently become 123 paise).
  const prefix = /(₹|INR|Rs\.?|USD|\$|EUR|€)\s*(\d[\d,]*(?:\.\d{1,2})?)(?!\d)(?!\.\d)(?!,?\d)/gi;
  // Suffix form:  1,234.56 INR | 20 Rs
  // Bounded digit/comma run: unlike the prefix form above (currency token
  // required first, decimal group optional after — no backtracking blowup),
  // here the currency token is required LAST and may be entirely absent, so
  // an unbounded `[\d,]*` backtracks quadratically over a long digit-only
  // run with no trailing currency marker. 18 digits (including commas) is
  // far beyond any real transaction amount, so this cannot affect a
  // legitimate match.
  const suffix = /(\d[\d,]{0,17}(?:\.\d{1,2})?)(?!\d)(?!\.\d)(?!,?\d)\s*(₹|INR|Rs\.?|USD|\$|EUR|€)/gi;

  const consider = (raw: string, decimal: string, index: number, currencyToken: string) => {
    const currency = currencyFromToken(currencyToken);
    if (!currency || !SUPPORTED_CURRENCIES.has(currency)) return;
    const minor = decimalToMinorUnits(decimal);
    if (minor === null) return;
    try {
      // Round-trip through Money to enforce the domain money invariant.
      const money = Money.fromMinorUnits(minor, currency);
      const json = money.toJSON();
      if (json.amountMinorUnits !== minor.toString()) return;
    } catch (err) {
      if (err instanceof InvalidMoneyError || err instanceof CurrencyMismatchError) return;
      throw err;
    }
    results.push({
      evidence: { minorUnits: minor, currency },
      raw: raw.trim(),
      index,
      role: inferRole(text, index),
    });
  };

  for (const m of text.matchAll(prefix)) {
    consider(m[0]!, m[2]!, m.index ?? 0, m[1]!);
  }
  for (const m of text.matchAll(suffix)) {
    consider(m[0]!, m[1]!, m.index ?? 0, m[2]!);
  }

  // De-duplicate overlapping prefix/suffix matches on the same span.
  const seen = new Set<string>();
  return results.filter((r) => {
    const key = `${r.index}:${r.evidence.minorUnits}:${r.evidence.currency}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const SNAPSHOT_LABEL = /(?:available\s+(?:balance|credit|limit)|balance|bal\.?|outstanding|credit\s+limit|limit|reward\s+points)/i;
const TRANSACTION_CONTEXT = /\b(?:debited|credited|paid|spent|withdrawn|transferred|received|refunded|reversed|charged|purchase|transaction|txn|amount|declined|failed|pending)\b/i;

function inferRole(text: string, index: number): ParsedAmount["role"] {
  const before = text.slice(Math.max(0, index - 50), index);
  // Short forward window: the verb must be adjacent to THIS amount, not
  // merely somewhere later in a long line (untrusted text could otherwise
  // pull distant verbs onto an injected number).
  const after = text.slice(index, index + 24);
  const transactionNear = TRANSACTION_CONTEXT.test(after) || TRANSACTION_CONTEXT.test(before);
  if (transactionNear && !/\b(?:balance|limit|outstanding)\b[^\n]{0,20}$/i.test(before)) {
    return "transaction";
  }
  if (SNAPSHOT_LABEL.test(before)) return "snapshot";
  if (transactionNear) return "transaction";
  return "unknown";
}
