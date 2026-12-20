/**
 * Event classification for parsed financial emails.
 *
 * Classification is a separate stage from parsing: it consumes only the
 * structured facts and hints produced by a template, never raw text.
 * It decides what kind of financial event the message describes, and
 * deliberately leaves unresolved cases as `ambiguous` instead of forcing
 * them into income/expense.
 *
 * Invariants enforced here:
 *  - failed/declined alerts never become completed payments
 *  - reversals and refunds stay distinct from new purchases/credits
 *  - credit-card repayments are their own category, not purchases
 *  - ATM withdrawals are cash movements, not merchant expenses
 *  - transfers stay transfers (never income/expense)
 *  - balance/statement notifications without transaction evidence stay
 *    notifications
 */

import type { ParsedEmail } from "./templates.js";
import type { GmailExtractionEventType } from "./types.js";

export interface ClassificationResult {
  readonly eventType: GmailExtractionEventType;
  /** Explainable reason codes for the decision. */
  readonly reasons: readonly string[];
}

export function classifyParsedEmail(parsed: ParsedEmail): ClassificationResult {
  const hints = new Set(parsed.hints);
  const status = parsed.status.kind === "present" ? parsed.status.value : "unknown";
  const direction = parsed.direction.kind === "present" ? parsed.direction.value : "none";
  const hasAmount = parsed.amount.kind === "present";

  // 1. OTP / security codes are never financial events.
  if (hints.has("otp")) {
    return { eventType: "non_financial", reasons: ["otp_security_message"] };
  }

  // 2. Marketing content. Without an amount it is plainly non-financial.
  //    With an amount but no explicit transaction status, it is ambiguous:
  //    promotional wording must never become an asserted payment.
  if (hints.has("marketing")) {
    if (!hasAmount) return { eventType: "non_financial", reasons: ["marketing_content"] };
    if (parsed.status.kind !== "present") {
      return { eventType: "ambiguous", reasons: ["marketing_with_amount"] };
    }
  }

  // 3. Failed or declined payments are never completed transactions.
  if (status === "declined" || status === "failed" || hints.has("failed")) {
    return { eventType: "failed_payment", reasons: ["declined_or_failed_status"] };
  }

  // 4. Reversals and refunds keep their own semantics.
  if (status === "reversed" || hints.has("reversal")) {
    return { eventType: "reversal", reasons: ["reversal_evidence"] };
  }
  if (status === "refunded" || hints.has("refund")) {
    return { eventType: "refund", reasons: ["refund_evidence"] };
  }

  // 5. Credit-card repayment is liability settlement, not a purchase.
  if (hints.has("credit_card") && hints.has("repayment")) {
    return { eventType: "credit_card_repayment", reasons: ["credit_card_repayment_evidence"] };
  }

  // 6. ATM cash withdrawal. A credit-card ATM cash advance is a different
  //    event with different liability semantics: do not guess.
  if (hints.has("atm")) {
    if (hints.has("credit_card")) {
      return {
        eventType: "ambiguous",
        reasons: ["credit_card_cash_advance_unsupported"],
      };
    }
    return { eventType: "atm_withdrawal", reasons: ["atm_withdrawal_evidence"] };
  }

  // 7. Credit-card purchase/transaction alert.
  if (hints.has("credit_card") && hasAmount) {
    return { eventType: "credit_card_purchase", reasons: ["credit_card_transaction_evidence"] };
  }

  // 8. Loan EMI before generic bank movement (EMI is a debit too).
  if (hints.has("emi")) {
    return { eventType: "loan_emi", reasons: ["emi_evidence"] };
  }

  // 9. Bill reminders are not payments.
  if (hints.has("bill_due") && !hasAmount) {
    return { eventType: "bill_reminder", reasons: ["bill_due_without_payment_evidence"] };
  }
  if (hints.has("bill_due") && direction === "none") {
    return { eventType: "bill_reminder", reasons: ["bill_due_without_direction"] };
  }

  // 10. Balance/statement notifications without transaction evidence come
  //     BEFORE rail detection: a statement mentioning "UPI" is still a
  //     statement, not a payment.
  if (!hasAmount && (parsed.snapshot || hints.has("statement") || hints.has("balance"))) {
    if (hints.has("statement")) {
      return { eventType: "statement_notification", reasons: ["statement_content"] };
    }
    return { eventType: "balance_notification", reasons: ["balance_content_without_transaction"] };
  }

  // 11. Payment rails. Direction is preserved on the event; transfers are
  //     never income or expense.
  if (parsed.rail === "upi") {
    return { eventType: "upi_payment", reasons: ["upi_rail_evidence"] };
  }
  if (parsed.rail === "neft") {
    return { eventType: "neft_transfer", reasons: ["neft_rail_evidence"] };
  }
  if (parsed.rail === "imps") {
    return { eventType: "imps_transfer", reasons: ["imps_rail_evidence"] };
  }
  if (parsed.rail === "rtgs") {
    return { eventType: "rtgs_transfer", reasons: ["rtgs_rail_evidence"] };
  }

  // 11. Debit-card purchase (distinct from a credit card and from a bank
  //     account transfer).
  if (hints.has("debit_card") && hints.has("purchase")) {
    return { eventType: "card_purchase", reasons: ["debit_card_purchase_evidence"] };
  }

  // 12. Plain bank-account movement: direction only, no purchase purpose.
  if (direction === "debit") {
    return { eventType: "bank_debit", reasons: ["bank_debit_evidence"] };
  }
  if (direction === "credit") {
    return { eventType: "bank_credit", reasons: ["bank_credit_evidence"] };
  }

  // 13. Balance/statement notifications without transaction evidence.
  if (parsed.snapshot && !hasAmount) {
    return { eventType: "balance_notification", reasons: ["balance_snapshot_only"] };
  }
  if (hints.has("statement")) {
    return { eventType: "statement_notification", reasons: ["statement_content"] };
  }
  if (hints.has("balance")) {
    return { eventType: "balance_notification", reasons: ["balance_content"] };
  }

  // 14. Something financial-looking remains but is unresolved.
  if (hasAmount) {
    return { eventType: "ambiguous", reasons: ["event_type_unresolved"] };
  }

  return { eventType: "non_financial", reasons: ["no_financial_evidence"] };
}
