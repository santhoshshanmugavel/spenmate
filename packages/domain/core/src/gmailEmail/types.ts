/**
 * Gmail financial-email extraction — pure domain types.
 *
 * This module converts caller-supplied Gmail message evidence into
 * structured financial-event evidence. It is deliberately I/O-free:
 * no Gmail calls, no database, no AI provider, no persistence.
 *
 * Design rules (from the Gmail-first product requirements):
 *  - Never invent a fact the source does not state.
 *  - Distinguish "not present in source", "not supported" and
 *    "not confidently extracted".
 *  - Preserve the exact descriptor alongside any interpretation.
 *  - Amounts are integer minor units (bigint), never floating point.
 *  - Snapshots (balance, available credit) are never transaction amounts.
 */

// ---------------------------------------------------------------------------
// Event taxonomy
// ---------------------------------------------------------------------------

/** Financial event categories this engine can distinguish. */
export type GmailExtractionEventType =
  | "bank_debit"
  | "bank_credit"
  | "upi_payment"
  | "neft_transfer"
  | "imps_transfer"
  | "rtgs_transfer"
  | "atm_withdrawal"
  | "card_purchase"
  | "credit_card_purchase"
  | "credit_card_repayment"
  | "refund"
  | "reversal"
  | "failed_payment"
  | "balance_notification"
  | "statement_notification"
  | "loan_emi"
  | "bill_reminder"
  | "non_financial"
  | "ambiguous";

/** Payment rail/channel, only when the source supports it. */
export type GmailPaymentRail =
  | "upi"
  | "neft"
  | "imps"
  | "rtgs"
  | "card"
  | "atm"
  | "autopay"
  | "unknown";

/** Funding instrument type. Distinct from rail and from account identity. */
export type GmailInstrumentType =
  | "bank_account"
  | "debit_card"
  | "credit_card"
  | "wallet"
  | "unknown";

/** Lifecycle of the event described by the message. */
export type GmailEventLifecycleStatus =
  | "successful"
  | "pending"
  | "failed"
  | "declined"
  | "reversed"
  | "refunded"
  | "authorization_only"
  | "unknown";

/** Money-movement direction relative to the user's instrument. */
export type GmailDirection = "debit" | "credit" | "none";

// ---------------------------------------------------------------------------
// Evidence value wrapper
// ---------------------------------------------------------------------------

export type MissingReason =
  | "not_present_in_source"
  | "not_supported"
  | "not_confidently_extracted";

/**
 * Explicit evidence state for every optional field:
 *  - present:     the source states it and it was extracted
 *  - missing:     why it is absent (never silently dropped)
 *  - conflicting: the source states more than one incompatible value
 */
export type ExtractedValue<T> =
  | { readonly kind: "present"; readonly value: T }
  | { readonly kind: "missing"; readonly reason: MissingReason }
  | { readonly kind: "conflicting"; readonly values: readonly T[] };

export function present<T>(value: T): ExtractedValue<T> {
  return { kind: "present", value };
}
export function missing<T>(reason: MissingReason): ExtractedValue<T> {
  return { kind: "missing", reason };
}
export function conflicting<T>(values: readonly T[]): ExtractedValue<T> {
  return { kind: "conflicting", values };
}

// ---------------------------------------------------------------------------
// Structured facts
// ---------------------------------------------------------------------------

/** An amount in integer minor units plus ISO-4217 currency code. */
export interface AmountEvidence {
  readonly minorUnits: bigint;
  readonly currency: string;
}

export interface InstrumentEvidence {
  readonly type: GmailInstrumentType;
  readonly institution: string | null;
  /** Last four digits only. Full numbers are never captured. */
  readonly last4: string | null;
}

/** A transaction identifier with its evidenced type. */
export interface IdentifierEvidence {
  readonly type: "upi_ref" | "utr" | "bank_ref" | "card_auth_code" | "opaque";
  readonly value: string;
}

/** Account/card context snapshot. Never a transaction amount. */
export interface AccountSnapshotEvidence {
  readonly kind:
    | "available_balance"
    | "current_balance"
    | "available_credit_limit"
    | "outstanding_amount"
    | "unknown";
  readonly amount: AmountEvidence;
}

// ---------------------------------------------------------------------------
// Input evidence
// ---------------------------------------------------------------------------

/**
 * Caller-supplied message evidence. Body text is handled transiently in
 * memory for parsing and is NEVER copied into the extraction result.
 */
export interface GmailMessageEvidence {
  readonly messageId: string;
  readonly threadId?: string;
  readonly senderAddress: string;
  readonly senderName?: string;
  readonly subject: string;
  readonly receivedAt: string;
  readonly bodyText: string;
  /**
   * True when the caller already knows bodyText was cut short upstream
   * (e.g. gmailApiClient.getGmailMessageText's own MAX_BODY_CHARS cap, which
   * applies BEFORE this text is received here and can leave bodyText at or
   * under MAX_BODY_LENGTH even though real content was discarded).
   * normalizeEmailEvidence ORs this with its own `bodyText.length >
   * MAX_BODY_LENGTH` check, so a caller that omits this field still gets
   * the length-based safety net. Optional and defaults to undefined/false
   * for callers (e.g. tests passing raw, uncapped text directly) that have
   * no upstream truncation to report.
   */
  readonly bodyTruncated?: boolean;
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

export interface ExtractionProvenance {
  readonly messageId: string;
  readonly threadId: string | null;
  readonly senderDomain: string;
  readonly templateId: string;
  readonly templateVersion: string;
  readonly parserVersion: string;
}

export type ConfidenceBand = "high" | "medium" | "low";

export interface ExtractionConfidence {
  /** 0..100, additive rule score. Not a probability. */
  readonly score: number;
  readonly band: ConfidenceBand;
  /** Explainable reason codes, in evaluation order. */
  readonly reasons: readonly string[];
}

export interface FinancialEmailExtraction {
  readonly eventType: GmailExtractionEventType;
  readonly lifecycleStatus: GmailEventLifecycleStatus;
  readonly direction: GmailDirection;
  /** Raw direction evidence, preserving conflicting states. */
  readonly directionEvidence: ExtractedValue<GmailDirection>;
  readonly rail: GmailPaymentRail;
  readonly amount: ExtractedValue<AmountEvidence>;
  /** Transaction date/time. Date-only stays YYYY-MM-DD. */
  readonly occurredAt: ExtractedValue<string>;
  readonly instrument: ExtractedValue<InstrumentEvidence>;
  readonly counterparty: ExtractedValue<string>;
  /** Exact descriptor/narration as received (never normalized away). */
  readonly descriptor: ExtractedValue<string>;
  readonly identifiers: readonly IdentifierEvidence[];
  readonly accountSnapshot: AccountSnapshotEvidence | null;
  readonly institution: string | null;
  readonly templateId: string;
  /** Whether the template is institution-specific (evidence-backed) or the generic recognizer. */
  readonly templateSupport: "institution_specific" | "generic";
  readonly confidence: ExtractionConfidence;
  readonly warnings: readonly string[];
  readonly provenance: ExtractionProvenance;
}
