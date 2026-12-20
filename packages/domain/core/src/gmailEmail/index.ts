/**
 * Gmail financial-email extraction module (pure domain logic).
 *
 * Public API:
 *  - extractFinancialEmail: message evidence -> structured extraction
 *  - resolveGmailTemplate / GMAIL_TEMPLATE_REGISTRY: template resolution
 *  - classifyParsedEmail: event classification stage
 *  - evaluateConfidence: explainable confidence stage
 */

export * from "./types.js";
export { extractFinancialEmail } from "./extract.js";
export {
  GMAIL_TEMPLATE_REGISTRY,
  SUPPORTED_INSTITUTION_TEMPLATE_IDS,
  EXTRACTION_PARSER_VERSION,
  HDFC_BANK_UPI_DEBIT_TEMPLATE,
  IDFC_CREDIT_CARD_TEMPLATE,
  GENERIC_FINANCIAL_ALERT_TEMPLATE,
  normalizeEmailEvidence,
  resolveGmailTemplate,
  type GmailEmailTemplate,
  type NormalizedEmail,
  type ParsedEmail,
} from "./templates.js";
export { classifyParsedEmail, type ClassificationResult } from "./classify.js";
export { evaluateConfidence } from "./confidence.js";
export { decimalToMinorUnits, findAmounts, type ParsedAmount } from "./amount.js";
export { findDates, type DateCandidate } from "./dates.js";
export { redactSensitive, MAX_BODY_LENGTH, isLikelyFinancialSender, extractEmailFromHeader, type EmailHint } from "./parse.js";
