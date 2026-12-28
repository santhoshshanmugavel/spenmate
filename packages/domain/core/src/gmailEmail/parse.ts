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

/**
 * Hard cap on body text processed per message (performance bound).
 *
 * Raised from 8,000 to 50,000 (Prompt 7): real-template benchmarking found
 * legitimate bank/UPI alert emails — boilerplate, fraud warnings, and
 * disclaimers genuinely included — can push several hundred characters
 * past 8,000 before the actual transaction content even starts, which was
 * silently losing real evidence (amount degrading to missing, the whole
 * message misclassified non_financial, zero candidate created — see
 * truncation-pairing.test.ts and gmailApiClient.test.ts's MIME-
 * concatenation tests). This is safe to raise because of two separate
 * facts, not one performance assumption:
 *  1. Every extraction regex in this module is now linear (bound, per
 *     docs/security/GMAIL_PARSING_REDOS_REMEDIATION.md §2) — processing a
 *     1,000,000-char body measures in single-digit milliseconds, so this
 *     is no longer a ReDoS mitigation and raising it introduces no
 *     performance risk.
 *  2. No raw body text is ever persisted regardless of cap size
 *     (gmailFinancialCandidatesRepo.ts stores only derived fields and the
 *     `warnings` string array — never bodyText), so a larger cap costs
 *     nothing from a storage/privacy angle either.
 * 50,000 is still a deliberate, meaningfully bounded ceiling — about 6x
 * generous headroom over the realistic-template benchmark above, while
 * remaining an explicit, documented limit rather than reverting to the
 * previous unbounded-feeling 200,000 figure. Must stay in sync with
 * MAX_BODY_CHARS in packages/domain/infra/src/gmailApiClient.ts.
 */
export const MAX_BODY_LENGTH = 50_000;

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
 * Hard cap on header values processed by this module (performance bound,
 * same defense-in-depth rationale as MAX_BODY_LENGTH below). RFC 5322
 * limits a header field line to 998 characters; no legitimate From:
 * header value is anywhere near this long. Unlike the body, there was no
 * cap anywhere in this pipeline on header values before this fix — this
 * closes that gap at the source, since extractEmailFromHeader is called
 * on raw, uncapped From: header text from both isLikelyFinancialSender
 * and normalizeEmailEvidence (and, upstream, gmailSync.ts).
 */
const MAX_HEADER_LENGTH = 998;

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
  const bounded = raw.length > MAX_HEADER_LENGTH ? raw.slice(0, MAX_HEADER_LENGTH) : raw;
  // Bounded capture: an unbounded `[^>]*` followed by a required `>` that
  // may be entirely absent backtracks quadratically over a long run with
  // no match — same root cause as the other findings in this module. The
  // content between the angle brackets is expected to be a bare email
  // address, so it is capped at 318 chars: RFC 5321's 64-octet local-part
  // limit + "@" (1) + RFC 1035's 253-char domain-name limit = 318.
  const m = bounded.match(/<([^>]{0,318})>/);
  return m && m[1] !== undefined ? m[1].trim() : bounded.trim();
}

export function normalizeEmailEvidence(input: GmailMessageEvidence): NormalizedEmail {
  const senderAddress = extractEmailFromHeader(input.senderAddress).toLowerCase();
  const at = senderAddress.lastIndexOf("@");
  const senderDomain = at >= 0 ? senderAddress.slice(at + 1) : "";
  const body = decodeBasicEntities(input.bodyText).replace(/\r\n/g, "\n");
  // Own length check: an independent safety net for any caller that passes
  // raw, uncapped text directly (e.g. a test, or a future caller that
  // doesn't go through getGmailMessageText). ORed with the caller's own
  // upstream signal (input.bodyTruncated) rather than replaced by it: the
  // upstream signal is the only honest source of truth for a caller like
  // gmailSync.ts, whose bodyText already arrives at or under
  // MAX_BODY_LENGTH (getGmailMessageText's own MAX_BODY_CHARS cap already
  // ran), so this length check alone could never detect that truncation —
  // which was exactly the bug (the `body_truncated` warning was dead code
  // for every real Gmail message; see
  // docs/security/GMAIL_PARSING_REDOS_REMEDIATION.md).
  const lengthExceeded = body.length > MAX_BODY_LENGTH;
  const truncated = input.bodyTruncated === true || lengthExceeded;
  const bodyText = lengthExceeded ? body.slice(0, MAX_BODY_LENGTH) : body;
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
  // Bounded local-/domain-part runs: an unbounded `[a-z0-9._-]*` (or `+`)
  // followed by a required `@`/`.` that may be entirely absent backtracks
  // quadratically over a long run with no match. Local-part capped at 64
  // chars (RFC 5321 octet limit); domain-part capped at 253 chars (RFC 1035
  // max domain-name length), same bounding technique as MASK_PREFIX below.
  const vpaShaped = /[a-z0-9][a-z0-9._-]{0,63}@[a-z][a-z0-9.-]{0,252}/i.test(text);
  // Bounded digit/comma run: see suffix regex in amount.ts for the same fix
  // and rationale. No real transaction amount needs more than 18 digits
  // (including comma separators).
  const amountLike = /(?:[₹$€]|\b(?:INR|USD|EUR|Rs\.?))\s*\d|\d[\d,]{0,17}\.\d{2}/i.test(text);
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
  const isCreditCard = /\bcredit\s+card\b/i.test(text);
  const isDebitCard = /\bdebit\s+card\b/i.test(text);
  // Both markers present (e.g. a debit-card transaction alert with an
  // unrelated "not applicable for credit card EMI" disclaimer elsewhere in
  // the same body) must never resolve to either type by priority — that
  // would silently misclassify a debit-card event as credit_card and let it
  // bypass the debit-card auto-match exclusion in matchAccount(). Mirrors
  // the debit/credit direction-conflict pattern above: report both
  // candidate interpretations and let the caller treat this as unresolved,
  // the same way it already treats multiple last4 matches.
  if (isCreditCard && isDebitCard) {
    return conflicting([
      { type: "debit_card" as GmailInstrumentType, last4 },
      { type: "credit_card" as GmailInstrumentType, last4 },
    ]);
  }
  const type: GmailInstrumentType = isCreditCard
    ? "credit_card"
    : isDebitCard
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
  // vpa and labelledVpa below share vpaShaped's unbounded local-/domain-part
  // shape (`[a-z0-9._-]*` before a required, possibly-absent "@"), but are
  // deliberately left unbounded: each is gated by a mandatory literal
  // prefix ("to"/"from"/"paid to"/"towards", or "VPA") that the expensive
  // local-part scan can only begin after. Unlike vpaShaped (no prefix at
  // all, so the scan restarts at every character position in a long run),
  // a prefix occurrence that is immediately followed by a long unbroken
  // run of local-part characters with no "@" can only exist a bounded
  // number of times before the string itself would have to be that long —
  // repeating the prefix densely (e.g. "VPA:x".repeat(n)) instead forces
  // each occurrence's local part to stop at the next prefix's own
  // non-local-part characters, bounding each attempt's cost to O(1).
  // Verified empirically below (adversarial.test.ts) rather than assumed.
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
  // Cap the header value before any processing — defense-in-depth,
  // independent of extractEmailFromHeader's own internal cap below (same
  // rationale as MAX_HEADER_LENGTH's doc comment).
  const bounded =
    senderAddressOrDomain.length > MAX_HEADER_LENGTH
      ? senderAddressOrDomain.slice(0, MAX_HEADER_LENGTH)
      : senderAddressOrDomain;
  // Strip display-name format ("Name <email>") before domain extraction so
  // "HDFC Bank <alerts@hdfcbank.com>" is treated as "alerts@hdfcbank.com".
  const cleaned = extractEmailFromHeader(bounded).toLowerCase();
  const raw = cleaned || bounded.trim().toLowerCase();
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
