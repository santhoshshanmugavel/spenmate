/**
 * Explainable confidence scoring.
 *
 * The score is an additive rule total in 0..100 that reflects evidence
 * quality, NOT a probability and NOT a parser-match flag. Every rule that
 * fires is recorded as a reason code so the outcome can be explained.
 *
 * No auto-save threshold is defined here: whether a score is sufficient
 * for automatic recording is a product decision for a later pass.
 */

import type { EmailHint } from "./parse.js";
import type { ParsedEmail } from "./templates.js";
import type { ConfidenceBand, ExtractionConfidence } from "./types.js";

export function evaluateConfidence(
  parsed: ParsedEmail,
  classification: { eventType: string; reasons: readonly string[] },
): ExtractionConfidence {
  let score = 20;
  const reasons: string[] = [];
  const add = (points: number, reason: string) => {
    score += points;
    reasons.push(`${reason}(${points > 0 ? "+" : ""}${points})`);
  };

  // Template quality: institution-specific means sender + wording matched a
  // documented format.
  if (parsed.templateSupport === "institution_specific") {
    add(30, "institution_template_matched");
  } else {
    add(0, "generic_template");
  }

  // Amount evidence.
  if (parsed.amount.kind === "present") add(20, "amount_present");
  else if (parsed.amount.kind === "conflicting") add(-20, "amount_conflicting");
  else add(-25, `amount_${parsed.amount.reason}`);

  // Status clarity.
  if (parsed.status.kind === "present" && parsed.status.value !== "unknown") {
    add(10, `status_${parsed.status.value}`);
  }

  // Date evidence.
  if (parsed.occurredAt.kind === "present") add(10, "date_present");
  else if (parsed.occurredAt.kind === "conflicting") add(-10, "date_conflicting");

  // Instrument identity (masked suffix only).
  if (parsed.instrument.kind === "present") add(10, "instrument_present");
  else if (parsed.instrument.kind === "conflicting") add(-10, "instrument_type_conflicting");

  // Stable references.
  if (parsed.identifiers.length > 0) add(8, "identifier_present");

  // Counterparty/descriptor evidence.
  if (parsed.counterparty.kind === "present") add(5, "counterparty_present");
  if (parsed.descriptor.kind === "present") add(3, "descriptor_present");

  // Snapshot-only messages are notifications, not transactions.
  if (parsed.snapshot && parsed.amount.kind !== "present") add(-20, "snapshot_only");

  // Hints that reduce certainty.
  const hints = new Set<EmailHint>(parsed.hints);
  if (hints.has("otp") || hints.has("marketing")) add(-10, "non_transaction_content");

  // Classification uncertainty.
  if (classification.eventType === "ambiguous") add(-15, "classification_ambiguous");

  // Direction conflicts.
  if (parsed.direction.kind === "conflicting") add(-10, "direction_conflicting");

  const clamped = Math.max(0, Math.min(100, score));
  const band: ConfidenceBand = clamped >= 70 ? "high" : clamped >= 40 ? "medium" : "low";
  return { score: clamped, band, reasons };
}
