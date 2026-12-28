/**
 * Extraction entry point.
 *
 * Turns caller-supplied Gmail message evidence into structured
 * financial-event evidence. Deterministic and side-effect free: same
 * input, same output. No network, no database, no AI provider.
 *
 * The result is evidence, not financial truth. Turning it into a
 * candidate or a transaction requires the existing domain validation and
 * user confirmation (later passes).
 */

import { Money } from "../Money.js";
import { classifyParsedEmail } from "./classify.js";
import { evaluateConfidence } from "./confidence.js";
import { redactSensitive } from "./parse.js";
import {
  EXTRACTION_PARSER_VERSION,
  normalizeEmailEvidence,
  resolveGmailTemplate,
  type ParsedEmail,
} from "./templates.js";
import {
  conflicting,
  missing,
  present,
  type ExtractedValue,
  type FinancialEmailExtraction,
  type GmailDirection,
  type GmailEventLifecycleStatus,
  type GmailExtractionEventType,
  type GmailMessageEvidence,
  type IdentifierEvidence,
  type InstrumentEvidence,
} from "./types.js";

const TRANSFER_EVENT_TYPES: ReadonlySet<GmailExtractionEventType> = new Set([
  "neft_transfer",
  "imps_transfer",
  "rtgs_transfer",
]);

function sanitizeExtracted<T extends string>(
  value: ExtractedValue<T>,
): { value: ExtractedValue<T>; redacted: boolean } {
  if (value.kind !== "present") return { value, redacted: false };
  const { text, redacted } = redactSensitive(value.value);
  return { value: present(text as T), redacted };
}

function lifecycleOf(parsed: ParsedEmail): GmailEventLifecycleStatus {
  return parsed.status.kind === "present" ? parsed.status.value : "unknown";
}

function directionOf(parsed: ParsedEmail, eventType: GmailExtractionEventType): GmailDirection {
  if (eventType === "non_financial") return "none";
  if (parsed.direction.kind === "present") return parsed.direction.value;
  return "none";
}

function assertMoneyInvariant(amount: ExtractedValue<{ minorUnits: bigint; currency: string }>): void {
  if (amount.kind !== "present") return;
  if (typeof amount.value.minorUnits !== "bigint") {
    throw new Error("Money invariant violated: amount must be bigint minor units.");
  }
  // Throws for invalid currency or representation.
  Money.fromMinorUnits(amount.value.minorUnits, amount.value.currency);
}

function assertEventInvariants(extraction: FinancialEmailExtraction): void {
  if (extraction.eventType === "failed_payment") {
    if (extraction.lifecycleStatus !== "failed" && extraction.lifecycleStatus !== "declined") {
      throw new Error("Invariant violated: failed_payment must not be a completed payment.");
    }
  }
  if (extraction.eventType === "non_financial" && extraction.amount.kind === "present") {
    throw new Error("Invariant violated: non-financial content must not carry a transaction amount.");
  }
}

export function extractFinancialEmail(input: GmailMessageEvidence): FinancialEmailExtraction {
  const normalized = normalizeEmailEvidence(input);
  const template = resolveGmailTemplate(normalized);
  const parsed = template.parse(normalized);
  const classification = classifyParsedEmail(parsed);
  const confidence = evaluateConfidence(parsed, classification);

  const eventType = classification.eventType;
  const lifecycleStatus = lifecycleOf(parsed);
  const direction = directionOf(parsed, eventType);

  // Non-financial messages never expose a transaction amount (OTP codes,
  // marketing prices are not money movements).
  const amount: ExtractedValue<{ minorUnits: bigint; currency: string }> =
    eventType === "non_financial"
      ? missing("not_supported")
      : parsed.amount;
  assertMoneyInvariant(amount);

  const counterparty = sanitizeExtracted(parsed.counterparty);
  const descriptor = sanitizeExtracted(parsed.descriptor);
  const identifiers: IdentifierEvidence[] = parsed.identifiers
    .map((identifier) => ({ ...identifier, value: redactSensitive(identifier.value).text }))
    .filter((identifier) => identifier.value.length > 0);

  const warnings = new Set<string>(parsed.warnings);
  if (counterparty.redacted || descriptor.redacted) warnings.add("sensitive_content_redacted");
  if (template.evidence === "generic") warnings.add("institution_unknown");
  if (eventType === "ambiguous") warnings.add("ambiguous_event_unresolved");
  if (eventType === "bank_credit") warnings.add("credit_is_not_income");
  if (
    TRANSFER_EVENT_TYPES.has(eventType) &&
    direction === "credit"
  ) {
    warnings.add("credit_is_not_income");
  }
  if (eventType === "refund") warnings.add("refund_not_income");
  if (eventType === "reversal") warnings.add("reversal_not_income");
  if (eventType === "credit_card_repayment") warnings.add("liability_settlement_not_expense");
  if (eventType === "failed_payment") warnings.add("failed_payment_not_completed");
  if (eventType === "atm_withdrawal") warnings.add("cash_withdrawal_purpose_unknown");
  if (TRANSFER_EVENT_TYPES.has(eventType)) warnings.add("transfer_not_income_or_expense");
  if (eventType === "balance_notification" || eventType === "statement_notification") {
    warnings.add("snapshot_is_not_transaction");
  }
  if (parsed.direction.kind === "conflicting") warnings.add("direction_conflicting");
  if (parsed.instrument.kind === "conflicting") warnings.add("instrument_type_conflicting");
  if (parsed.snapshot && eventType !== "balance_notification" && eventType !== "statement_notification") {
    warnings.add("account_snapshot_present");
  }

  const instrument: ExtractedValue<InstrumentEvidence> =
    parsed.instrument.kind === "present"
      ? present({
          type: parsed.instrument.value.type,
          institution: parsed.institution,
          last4: parsed.instrument.value.last4,
        })
      : parsed.instrument.kind === "conflicting"
        ? conflicting(
            parsed.instrument.values.map((v) => ({
              type: v.type,
              institution: parsed.institution,
              last4: v.last4,
            })),
          )
        : parsed.instrument;

  const extraction: FinancialEmailExtraction = {
    eventType,
    lifecycleStatus,
    direction,
    directionEvidence: parsed.direction,
    rail: parsed.rail,
    amount,
    occurredAt: parsed.occurredAt,
    instrument,
    counterparty: counterparty.value,
    descriptor: descriptor.value,
    identifiers,
    accountSnapshot: parsed.snapshot,
    institution: parsed.institution,
    templateId: parsed.templateId,
    templateSupport: parsed.templateSupport,
    confidence,
    warnings: [...warnings],
    provenance: {
      messageId: input.messageId,
      threadId: input.threadId ?? null,
      senderDomain: normalized.senderDomain,
      templateId: template.id,
      templateVersion: template.version,
      parserVersion: EXTRACTION_PARSER_VERSION,
    },
  };

  assertEventInvariants(extraction);
  return extraction;
}
