/**
 * Template registry for Gmail financial notifications.
 *
 * Only templates with real evidence are registered as institution-specific:
 *  - HDFC Bank account UPI debit  (Notion Scenario 1, user-supplied example)
 *  - IDFC FIRST Bank credit card  (Notion credit-card example)
 *
 * Everything else goes through the generic recognizer, which extracts only
 * clearly stated facts and reports the institution as unknown. There is no
 * claim of universal bank support: a template is added only when a real
 * source format is documented and covered by a fixture.
 */

import {
  normalizeEmailEvidence,
  extractAmountEvidence,
  extractDateEvidence,
  extractDirection,
  extractIdentifiers,
  extractInstrument,
  extractCounterparty,
  extractDescriptor,
  extractRail,
  extractStatus,
  extractHints,
  type EmailHint,
  type NormalizedEmail,
} from "./parse.js";
import type {
  AccountSnapshotEvidence,
  AmountEvidence,
  ExtractedValue,
  GmailDirection,
  GmailEventLifecycleStatus,
  GmailInstrumentType,
  GmailPaymentRail,
  IdentifierEvidence,
} from "./types.js";

export const EXTRACTION_PARSER_VERSION = "1.0.0";

export interface ParsedEmail {
  readonly templateId: string;
  readonly templateVersion: string;
  readonly institution: string | null;
  readonly templateSupport: "institution_specific" | "generic";
  readonly amount: ExtractedValue<AmountEvidence>;
  readonly snapshot: AccountSnapshotEvidence | null;
  readonly direction: ExtractedValue<GmailDirection>;
  readonly status: ExtractedValue<GmailEventLifecycleStatus>;
  readonly occurredAt: ExtractedValue<string>;
  readonly instrument: ExtractedValue<{ type: GmailInstrumentType; last4: string }>;
  readonly counterparty: ExtractedValue<string>;
  readonly descriptor: ExtractedValue<string>;
  readonly identifiers: readonly IdentifierEvidence[];
  readonly rail: GmailPaymentRail;
  readonly hints: readonly EmailHint[];
  readonly warnings: readonly string[];
}

export interface GmailEmailTemplate {
  readonly id: string;
  readonly version: string;
  readonly institution: string | null;
  readonly senderDomains: readonly string[];
  readonly evidence: "documented" | "generic";
  matches(email: NormalizedEmail): boolean;
  parse(email: NormalizedEmail): ParsedEmail;
}

interface TemplateContext {
  readonly templateId: string;
  readonly templateVersion: string;
  readonly institution: string | null;
  readonly support: "institution_specific" | "generic";
  readonly instrumentType?: GmailInstrumentType;
  readonly rail?: GmailPaymentRail;
}

function parseFacts(email: NormalizedEmail, context: TemplateContext): ParsedEmail {
  const text = email.combinedText;
  const amountResult = extractAmountEvidence(text);
  const dateResult = extractDateEvidence(text);
  const warnings = [...amountResult.warnings, ...dateResult.warnings];
  if (email.truncated) warnings.push("body_truncated");

  let instrument = extractInstrument(text);
  if (context.instrumentType && instrument.kind === "present") {
    instrument = {
      kind: "present",
      value: {
        type:
          instrument.value.type === "unknown" ? context.instrumentType : instrument.value.type,
        last4: instrument.value.last4,
      },
    };
  }

  return {
    templateId: context.templateId,
    templateVersion: context.templateVersion,
    institution: context.institution,
    templateSupport: context.support,
    amount: amountResult.amount,
    snapshot: amountResult.snapshot,
    direction: extractDirection(text),
    status: extractStatus(text),
    occurredAt: dateResult.occurredAt,
    instrument,
    counterparty: extractCounterparty(text),
    descriptor: extractDescriptor(text),
    identifiers: extractIdentifiers(text),
    rail: context.rail ?? extractRail(text),
    hints: extractHints(text),
    warnings,
  };
}

function senderMatches(email: NormalizedEmail, domains: readonly string[]): boolean {
  return domains.some(
    (d) => email.senderDomain === d || email.senderDomain.endsWith(`.${d}`),
  );
}

/**
 * HDFC Bank account UPI debit alert.
 * Evidence: Notion Scenario 1 (user-supplied example, fields only).
 */
export const HDFC_BANK_UPI_DEBIT_TEMPLATE: GmailEmailTemplate = {
  id: "hdfc-bank-upi-debit",
  version: "1.0.0",
  institution: "HDFC Bank",
  senderDomains: ["hdfcbank.com"],
  evidence: "documented",
  matches: (email) =>
    senderMatches(email, ["hdfcbank.com"]) &&
    /\bUPI\b/i.test(email.combinedText) &&
    /\bdebit(?:ed)?\b/i.test(email.combinedText) &&
    // Marketing mail must never be claimed as an institution transaction
    // template just because it mentions UPI and debit.
    !extractHints(email.combinedText).includes("marketing"),
  parse: (email) =>
    parseFacts(email, {
      templateId: "hdfc-bank-upi-debit",
      templateVersion: "1.0.0",
      institution: "HDFC Bank",
      support: "institution_specific",
      instrumentType: "bank_account",
      rail: "upi",
    }),
};

/**
 * IDFC FIRST Bank credit-card transaction alert.
 * Evidence: Notion credit-card notification example.
 */
export const IDFC_CREDIT_CARD_TEMPLATE: GmailEmailTemplate = {
  id: "idfc-credit-card",
  version: "1.0.0",
  institution: "IDFC FIRST Bank",
  senderDomains: ["idfcfirstbank.com"],
  evidence: "documented",
  matches: (email) =>
    senderMatches(email, ["idfcfirstbank.com"]) &&
    /\bcredit\s+card\b/i.test(email.combinedText),
  parse: (email) =>
    parseFacts(email, {
      templateId: "idfc-credit-card",
      templateVersion: "1.0.0",
      institution: "IDFC FIRST Bank",
      support: "institution_specific",
      instrumentType: "credit_card",
    }),
};

/**
 * Generic financial-alert recognizer. Always matches as the last resort.
 * It makes no institution claim and extracts only clearly stated fields.
 */
export const GENERIC_FINANCIAL_ALERT_TEMPLATE: GmailEmailTemplate = {
  id: "generic-financial-alert",
  version: "1.0.0",
  institution: null,
  senderDomains: [],
  evidence: "generic",
  matches: () => true,
  parse: (email) =>
    parseFacts(email, {
      templateId: "generic-financial-alert",
      templateVersion: "1.0.0",
      institution: null,
      support: "generic",
    }),
};

/** Ordered by specificity; the generic recognizer is always last. */
export const GMAIL_TEMPLATE_REGISTRY: readonly GmailEmailTemplate[] = [
  HDFC_BANK_UPI_DEBIT_TEMPLATE,
  IDFC_CREDIT_CARD_TEMPLATE,
  GENERIC_FINANCIAL_ALERT_TEMPLATE,
];

/**
 * Institution templates that are actually implemented and fixture-tested.
 * Anything not listed here is NOT supported, regardless of how plausible an
 * email looks.
 */
export const SUPPORTED_INSTITUTION_TEMPLATE_IDS: readonly string[] = [
  "hdfc-bank-upi-debit",
  "idfc-credit-card",
];

export function resolveGmailTemplate(email: NormalizedEmail): GmailEmailTemplate {
  for (const template of GMAIL_TEMPLATE_REGISTRY) {
    if (template.matches(email)) return template;
  }
  // The generic template always matches; this is unreachable unless the
  // registry is misconfigured.
  return GENERIC_FINANCIAL_ALERT_TEMPLATE;
}

export { normalizeEmailEvidence, type NormalizedEmail };
