/**
 * Field parsers for Gmail financial-email evidence.
 *
 * Parsing is separate from classification and from financial validation:
 * this module only reports what the text states, with explicit
 * missing/conflicting states. It never decides whether an event is
 * income, expense, transfer or a valid transaction.
 */

import { findAmounts } from "./amount.js";
import { findDates } from "./dates.js";
import {
  conflicting,
  missing,
  present,
  type AccountSnapshotEvidence,
  type AmountEvidence,
  type ExtractedValue,
  type GmailDirection,
  type GmailEventLifecycleStatus,
  type GmailInstrumentType,
  type GmailMessageEvidence,
  type GmailPaymentRail,
  type IdentifierEvidence,
} from "./types.js";

/** Hard cap on body text processed per message (performance bound). */
export const MAX_BODY_LENGTH = 200_000;

export interface NormalizedEmail {
  readonly senderAddress: string;
  readonly senderDomain: string;
  readonly subject: string;
  readonly bodyText: string;
  readonly receivedAt: string;
  readonly combinedText: string;
  readonly truncated: boolean;
}

function decodeBasicEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

/**
 * Extracts the bare email address from an RFC 2822 From: header value.
 *
 * Handles:
 *  - `alerts@hdfcbank.com` (simple)
 *  - `HDFC Bank <alerts@hdfcbank.com>` (display name)
 *  - `"HDFC Bank" <alerts@hdfcbank.com>` (quoted display name)
 *
 * Returns the raw string when no angle-bracket pair is present.
 * Never returns attachment data or external content.
 */
export function extractEmailFromHeader(raw: string): string {
  const m = raw.match(/<([^>]*)>/);
  return m && m[1] !== undefined ? m[1].trim() : raw.trim();
}

export function normalizeEmailEvidence(input: GmailMessageEvidence): NormalizedEmail {
  const senderAddress = extractEmailFromHeader(input.senderAddress).toLowerCase();
  const at = senderAddress.lastIndexOf("@");
  const senderDomain = at >= 0 ? senderAddress.slice(at + 1) : "";
  const body = decodeBasicEntities(input.bodyText).replace(/\r\n/g, "\n");
  const truncated = body.length > MAX_BODY_LENGTH;
  const bodyText = truncated ? body.slice(0, MAX_BODY_LENGTH) : body;
  // Subject is attacker-controlled text too: cap it like the body.
  const subject = input.subject.slice(0, 1000);
  return {
    senderAddress,
    senderDomain,
    subject,
    bodyText,
    receivedAt: input.receivedAt,
    combinedText: `${subject}\n${bodyText}`,
    truncated,
  };
}

// ---------------------------------------------------------------------------
// Amounts
// ---------------------------------------------------------------------------

export interface AmountEvidenceResult {
  readonly amount: ExtractedValue<AmountEvidence>;
  readonly snapshot: AccountSnapshotEvidence | null;
  readonly warnings: readonly string[];
}

export function extractAmountEvidence(text: string): AmountEvidenceResult {
  const found = findAmounts(text);
  const transaction = found.filter((a) => a.role === "transaction");
  const snapshotAmounts = found.filter((a) => a.role === "snapshot");
  const warnings: string[] = [];

  const distinct = new Map<string, AmountEvidence>();
  for (const a of transaction) {
    distinct.set(`${a.evidence.minorUnits}:${a.evidence.currency}`, a.evidence);
  }

  let amount: ExtractedValue<AmountEvidence>;
  if (distinct.size === 1) {
    amount = present([...distinct.values()][0]!);
  } else if (distinct.size > 1) {
    amount = conflicting([...distinct.values()]);
    warnings.push("conflicting_transaction_amounts");
  } else {
    amount = missing("not_present_in_source");
  }

  let snapshot: AccountSnapshotEvidence | null = null;
  const snap = snapshotAmounts[0];
  if (snap) {
    const before = text.slice(Math.max(0, snap.index - 80), snap.index).toLowerCase();
    const kind: AccountSnapshotEvidence["kind"] = /available\s+credit|credit\s+limit/.test(before)
      ? "available_credit_limit"
      : /outstanding/.test(before)
        ? "outstanding_amount"
        : /available\s+balance/.test(before)
          ? "available_balance"
          : /balance|bal\.?/.test(before)
            ? "current_balance"
            : "unknown";
    snapshot = { kind, amount: snap.evidence };
  }

  return { amount, snapshot, warnings };
}

// ---------------------------------------------------------------------------
// Direction / status / rail
// ---------------------------------------------------------------------------

export function extractDirection(text: string): ExtractedValue<GmailDirection> {
  const debit =
    /\b(?:debited|debit|withdrawn|withdrawal|spent|paid|purchase[d]?|sent|charged)\b/i.test(text) ||
    /\btransferred\s+from\b/i.test(text);
  const credit =
    /\b(?:credited|credit|received|deposited|refund(?:ed)?|reversed)\b/i.test(text) ||
    /\btransferred\s+to\b/i.test(text);
  if (debit && credit) return conflicting(["debit", "credit"]);
  if (debit) return present("debit");
  if (credit) return present("credit");
  return missing("not_present_in_source");
}

export function extractStatus(text: string): ExtractedValue<GmailEventLifecycleStatus> {
  // Most specific / most consequential first.
  if (/\b(?:declined|denied|unsuccessful|failed|failure)\b/i.test(text)) return present("declined");
  if (/\b(?:reversed|reversal)\b/i.test(text)) return present("reversed");
  if (/\brefund(?:ed)?\b/i.test(text)) return present("refunded");
  if (/\b(?:pending|processing|on hold)\b/i.test(text)) return present("pending");
  if (/\b(?:authorization hold|authorized|authorisation|authorization)\b/i.test(text) && !/\bsuccess/i.test(text)) {
    return present("authorization_only");
  }
  if (/\b(?:successful(?:ly)?|success|completed|approved|processed)\b/i.test(text)) return present("successful");
  return missing("not_present_in_source");
}

export function extractRail(text: string): GmailPaymentRail {
  // A bare email address is NOT UPI evidence (it could be a support address).
  // UPI requires an explicit UPI/VPA mention, or a VPA-shaped handle next to
  // an actual amount.
  const vpaShaped = /[a-z0-9][a-z0-9._-]*@[a-z][a-z0-9.-]+/i.test(text);
  const amountLike = /(?:[₹$€]|\b(?:INR|USD|EUR|Rs\.?))\s*\d|\d[\d,]*\.\d{2}/i.test(text);
  if (/\bUPI\b|\bVPA\b/i.test(text) || (vpaShaped && amountLike)) return "upi";
  if (/\bNEFT\b/i.test(text)) return "neft";
  if (/\bIMPS\b/i.test(text)) return "imps";
  if (/\bRTGS\b/i.test(text)) return "rtgs";
  if (/\bATM\b|cash\s+withdrawal/i.test(text)) return "atm";
  if (/\b(?:credit|debit)\s+card\b|\bcard\b/i.test(text)) return "card";
  if (/\b(?:auto-?pay|standing instruction|mandate)\b/i.test(text)) return "autopay";
  return "unknown";
}

// ---------------------------------------------------------------------------
// Instrument (masked suffix only)
// ---------------------------------------------------------------------------

// Bounded mask runs: an unbounded `[x*•]{2,}` backtracks quadratically on a
// long run of x's (a hostile or merely noisy body froze extraction for
// minutes). Masks in real alerts are short, so cap them.
const MASK_PREFIX = "(?:ending(?:\\s+in|\\s+with)?|x{2,12}|[x*•]{2,12}|\\.{2,12}|…{1,12})";

export function extractInstrument(text: string): ExtractedValue<{
  type: GmailInstrumentType;
  last4: string;
}> {
  const last4Matches = new Map<string, string>();
  const patterns = [
    new RegExp(`${MASK_PREFIX}\\s*(\\d{4})\\b`, "gi"),
    /\bA\/c\s*(?:No\.?\s*)?(?:[xX*•]+)?(\d{4})\b/g,
  ];
  for (const pattern of patterns) {
    for (const m of text.matchAll(pattern)) {
      // Reject a 4-digit group that is only the start of a full spaced card
      // number ("ending 4111 1111 1111 1111"): the suffix would be fabricated.
      const tail = text.slice((m.index ?? 0) + m[0].length);
      if (/^\s\d{4}(?:\s\d{4})+/.test(tail)) continue;
      last4Matches.set(m[1]!, m[1]!);
    }
  }
  const values = [...last4Matches.values()];
  if (values.length === 0) return missing("not_present_in_source");
  if (values.length > 1) {
    return conflicting(
      values.map((last4) => ({ type: "unknown" as GmailInstrumentType, last4 })),
    );
  }

  const last4 = values[0]!;
  const type: GmailInstrumentType = /\bcredit\s+card\b/i.test(text)
    ? "credit_card"
    : /\bdebit\s+card\b/i.test(text)
      ? "debit_card"
      : /\b(?:a\/c|account)\b/i.test(text)
        ? "bank_account"
        : "unknown";
  return present({ type, last4 });
}

// ---------------------------------------------------------------------------
// Identifiers (label-gated: no bare numbers are ever treated as references)
// ---------------------------------------------------------------------------

export function extractIdentifiers(text: string): IdentifierEvidence[] {
  const out: IdentifierEvidence[] = [];
  // One opaque value is labelled once, by its most specific evidenced type.
  // (A UPI reference also matches the generic "transaction reference" shape;
  // it must not be reported twice under two types.)
  const seenValues = new Set<string>();
  const add = (type: IdentifierEvidence["type"], value: string | undefined) => {
    if (!value || seenValues.has(value)) return;
    seenValues.add(value);
    out.push({ type, value });
  };

  for (const m of text.matchAll(/\bUPI\s*(?:transaction\s*)?(?:ref(?:erence)?|RRN|ID|no\.?)\s*[:#-]?\s*(\d{12})\b/gi)) {
    add("upi_ref", m[1]);
  }
  for (const m of text.matchAll(/\bUTR\b(?:\s*(?:no\.?|number|:))?\s*[:#-]?\s*([A-Z0-9]{8,22})\b/g)) {
    add("utr", m[1]);
  }
  for (const m of text.matchAll(/\b(?:transaction|bank)\s*(?:ref(?:erence)?|ID|no\.?)\s*[:#-]?\s*([A-Z0-9]{6,24})\b/gi)) {
    add("bank_ref", m[1]);
  }
  for (const m of text.matchAll(/\b(?:approval|authorization|authorisation|auth)\s*code\s*[:#-]?\s*([A-Z0-9]{4,10})\b/gi)) {
    add("card_auth_code", m[1]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Counterparty / descriptor
// ---------------------------------------------------------------------------

export function extractCounterparty(text: string): ExtractedValue<string> {
  const vpa = /(?:to|from|paid\s+to|towards)\s+(?:VPA\s+)?([a-z0-9][a-z0-9._-]*@[a-z][a-z0-9.-]+)/i.exec(text);
  if (vpa?.[1]) return present(vpa[1]);
  const labelledVpa = /\bVPA\s*[:=-]?\s*([a-z0-9][a-z0-9._-]*@[a-z][a-z0-9.-]+)/i.exec(text);
  if (labelledVpa?.[1]) return present(labelledVpa[1]);
  const named = /(?:paid\s+to|towards|beneficiary)\s*[:=-]?\s*([A-Za-z0-9&][A-Za-z0-9&._\- ]{1,50}?)(?:\s+on\b|\s+using\b|[.,\n])/i.exec(text);
  if (named?.[1]) return present(named[1].trim());
  return missing("not_present_in_source");
}

export function extractDescriptor(text: string): ExtractedValue<string> {
  const m = /(?:merchant|narration|description|remark|descriptor)\s*[:=-]\s*([^\n]{1,80})/i.exec(text);
  if (m?.[1]) return present(m[1].trim());
  return missing("not_present_in_source");
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

export interface DateEvidenceResult {
  readonly occurredAt: ExtractedValue<string>;
  readonly warnings: readonly string[];
}

export function extractDateEvidence(text: string): DateEvidenceResult {
  const dates = findDates(text);
  const warnings: string[] = [];
  if (dates.length === 0) {
    return { occurredAt: missing("not_present_in_source"), warnings };
  }
  if (dates.some((d) => d.ambiguous)) {
    warnings.push("ambiguous_numeric_date");
    return { occurredAt: missing("not_confidently_extracted"), warnings };
  }
  const distinct = new Map<string, string>();
  for (const d of dates) distinct.set(d.value, d.value);
  if (distinct.size > 1) {
    warnings.push("conflicting_dates");
    return { occurredAt: conflicting([...distinct.values()]), warnings };
  }
  if (dates.some((d) => d.timeAssumedIst)) warnings.push("timezone_assumed_ist");
  return { occurredAt: present([...distinct.values()][0]!), warnings };
}

// ---------------------------------------------------------------------------
// Content hints (classification inputs, never financial truth)
// ---------------------------------------------------------------------------

export type EmailHint =
  | "otp"
  | "marketing"
  | "credit_card"
  | "debit_card"
  | "repayment"
  | "refund"
  | "reversal"
  | "failed"
  | "balance"
  | "statement"
  | "emi"
  | "bill_due"
  | "atm"
  | "purchase";

export function extractHints(text: string): readonly EmailHint[] {
  const hints: EmailHint[] = [];
  const add = (hint: EmailHint, test: boolean) => {
    if (test) hints.push(hint);
  };
  add("otp", /\bOTP\b[^\n.]{0,25}\d{4,8}|\d{4,8}[^\n.]{0,20}\bOTP\b|one[- ]time password[^\n.]{0,25}\d/i.test(text));
  add(
    "marketing",
    /\b(?:offer|discount|cashback offer|apply now|limited period|unsubscribe|upgrade now)\b/i.test(text),
  );
  add("credit_card", /\bcredit\s+card\b/i.test(text));
  add("debit_card", /\bdebit\s+card\b/i.test(text));
  add(
    "repayment",
    /\bpayment\b[^\n]{0,30}\breceived\s+(?:towards|for|against)\b|\bcard\s+payment\b|\bbill\s+paid\b|\brepayment\b|\bautopay\b/i.test(text),
  );
  add("refund", /\brefund(?:ed)?\b/i.test(text));
  add("reversal", /\brevers(?:ed|al)\b/i.test(text));
  add("failed", /\b(?:declined|failed|unsuccessful)\b/i.test(text));
  add("balance", /\bbalance\b/i.test(text));
  add("statement", /\bstatement\b/i.test(text));
  add("emi", /\bEMI\b|loan\s+installment/i.test(text));
  add("bill_due", /\b(?:bill|amount)\b[^\n]{0,40}\bdue\b|\bdue\s+(?:on|by)\b/i.test(text));
  add("atm", /\bATM\b|cash\s+withdrawal/i.test(text));
  add("purchase", /\b(?:purchase|spent|paid|debited)\b/i.test(text));
  return hints;
}

// ---------------------------------------------------------------------------
// Sensitive-content guards
// ---------------------------------------------------------------------------

/**
 * Redacts anything that looks like credential material before it can leave
 * the extraction boundary: full card/account numbers and OTP codes.
 * The parsing layer never captures these deliberately; this is defence in
 * depth for free-text fields.
 */
export function redactSensitive(text: string): { text: string; redacted: boolean } {
  let redacted = false;
  // 13-19 digit runs are card/account-length. A 12-digit UPI RRN is a
  // legitimate identifier and must survive.
  let out = text.replace(/\b\d(?:[ -]?\d){12,18}\b/g, () => {
    redacted = true;
    return "[redacted]";
  });
  out = out.replace(/\b(?:OTP|one[- ]time password|code)\b[^0-9\n]{0,12}\d{4,8}\b/gi, (match) => {
    redacted = true;
    return match.replace(/\d{4,8}/, "[redacted]");
  });
  return { text: out, redacted };
}

// ---------------------------------------------------------------------------
// Financial-sender pre-filter
// ---------------------------------------------------------------------------

/**
 * Quick heuristic to decide whether a sender domain is likely to be a
 * bank, card issuer, payment-processor, or fintech — worth fetching the
 * message body for extraction.
 *
 * Returns true when the domain matches any of the following patterns:
 *  - Known Indian bank / payment-processor exact domains
 *  - Domain containing financial keywords (bank, pay, upi, fin, card, etc.)
 *  - Common notification sub-domain patterns (alerts.*, noreply.*)
 *
 * This is a permissive filter: false negatives (missed financial emails)
 * are more costly than false positives (extra body fetches for non-financial
 * emails). Unknown senders are allowed through; the extraction engine will
 * classify them as non_financial if no evidence is found, so no incorrect
 * candidates are created.
 *
 * Returns false only for clearly non-financial domains that the extraction
 * engine would never classify as financial anyway.
 *
 * Pure, synchronous, no network calls.
 */
export function isLikelyFinancialSender(senderAddressOrDomain: string): boolean {
  if (!senderAddressOrDomain) return false;
  // Strip display-name format ("Name <email>") before domain extraction so
  // "HDFC Bank <alerts@hdfcbank.com>" is treated as "alerts@hdfcbank.com".
  const cleaned = extractEmailFromHeader(senderAddressOrDomain).toLowerCase();
  const raw = cleaned || senderAddressOrDomain.trim().toLowerCase();
  const domain = raw.includes("@") ? raw.slice(raw.lastIndexOf("@") + 1) : raw;
  if (!domain) return false;

  // Explicitly non-financial domains we can skip confidently.
  const skipDomains = new Set([
    "gmail.com", "yahoo.com", "hotmail.com", "outlook.com", "live.com",
    "icloud.com", "me.com", "protonmail.com", "zoho.com",
    "linkedin.com", "facebook.com", "twitter.com", "instagram.com",
    "noreply.github.com", "github.com",
  ]);
  if (skipDomains.has(domain)) return false;

  // Known Indian financial institution domains.
  const knownFinancialDomains = new Set([
    "hdfcbank.com", "icicibank.com", "axisbank.com", "sbi.co.in", "sbicards.com",
    "kotak.com", "kotakbank.com", "yesbank.in", "indusind.com", "rblbank.com",
    "bandhanbank.com", "idfcfirstbank.com", "federalbank.co.in",
    "pnbindia.in", "canarabank.in", "unionbankofindia.co.in",
    "paytm.com", "phonepe.com", "razorpay.com", "stripe.com", "razorpay.in",
    "nsdl.co.in", "cmsitrust.com", "amex.com", "americanexpress.com",
    "citibank.com", "standardchartered.com", "hsbc.co.in", "hsbc.com",
    "dbs.com", "barodampay.com",
  ]);
  if (knownFinancialDomains.has(domain)) return true;

  // Financial keyword in the domain name or any sub-domain.
  const financialKeywords = [
    "bank", "pay", "upi", "fin", "card", "credit", "debit",
    "invest", "money", "cash", "wallet", "loan", "emi",
    "insurance", "mutual", "fund", "nse", "bse", "sebi",
    "alert", "txn", "notify", "notification",
  ];
  for (const kw of financialKeywords) {
    if (domain.includes(kw)) return true;
  }

  // Permit everything else through (permissive-by-default).
  return true;
}
