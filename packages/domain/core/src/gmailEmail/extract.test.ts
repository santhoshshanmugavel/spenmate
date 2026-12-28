import { describe, it, expect } from "vitest";
import { extractFinancialEmail } from "./extract.js";
import {
  HDFC_UPI_DEBIT,
  IDFC_CREDIT_CARD_PURCHASE,
  GENERIC_UPI_DEBIT,
  NEFT_CREDIT,
  IMPS_TRANSFER,
  ATM_WITHDRAWAL,
  CREDIT_CARD_REPAYMENT,
  REFUND,
  REVERSAL,
  FAILED_PAYMENT,
  BALANCE_ONLY,
  STATEMENT,
  LOAN_EMI,
  BILL_REMINDER,
  MARKETING,
  OTP_WITH_AMOUNT,
  AMBIGUOUS_AMOUNT_ONLY,
  CONFLICTING_AMOUNTS,
  AMBIGUOUS_DATE,
  USD_PAYMENT,
  MASKED_ACCOUNT,
  DUPLICATE_NOTIFICATION_A,
  DUPLICATE_NOTIFICATION_B,
  MALFORMED,
  PLAIN_EMAIL_WITH_ADDRESS,
  BALANCE_WITH_UPI_MENTION,
  CARD_PURCHASE_PAYMENT_RECEIVED,
  DIRECTION_CONFLICT,
  THREE_DECIMAL_AMOUNT,
  MASK_THEN_FULL_CARD,
  PENDING_PAYMENT,
  HDFC_MARKETING,
  HTML_TEMPLATED_UPI_DEBIT,
  DEBIT_CARD_ONLY_PURCHASE,
  INSTRUMENT_TYPE_CONFLICT,
} from "./fixtures.js";
import { GMAIL_TEMPLATE_REGISTRY, SUPPORTED_INSTITUTION_TEMPLATE_IDS } from "./templates.js";
import { decimalToMinorUnits } from "./amount.js";
import { findDates } from "./dates.js";

describe("extractFinancialEmail — documented institution templates", () => {
  it("extracts the HDFC UPI debit with institution-specific support", () => {
    const r = extractFinancialEmail(HDFC_UPI_DEBIT);
    expect(r.eventType).toBe("upi_payment");
    expect(r.templateId).toBe("hdfc-bank-upi-debit");
    expect(r.templateSupport).toBe("institution_specific");
    expect(r.institution).toBe("HDFC Bank");
    expect(r.direction).toBe("debit");
    expect(r.rail).toBe("upi");
    expect(r.amount.kind).toBe("present");
    if (r.amount.kind === "present") {
      expect(r.amount.value.minorUnits).toBe(2000n);
      expect(r.amount.value.currency).toBe("INR");
      expect(typeof r.amount.value.minorUnits).toBe("bigint");
    }
    expect(r.instrument.kind).toBe("present");
    if (r.instrument.kind === "present") {
      expect(r.instrument.value.type).toBe("bank_account");
      expect(r.instrument.value.last4).toBe("8584");
    }
    expect(r.identifiers).toContainEqual({ type: "upi_ref", value: "123456789012" });
    expect(r.counterparty.kind).toBe("present");
    if (r.counterparty.kind === "present") expect(r.counterparty.value).toBe("asrin.store@ybl");
    expect(r.occurredAt.kind).toBe("present");
    if (r.occurredAt.kind === "present") expect(r.occurredAt.value).toBe("2026-12-11");
    expect(r.lifecycleStatus).not.toBe("failed");
  });

  it("extracts the IDFC credit-card purchase with a credit-limit snapshot", () => {
    const r = extractFinancialEmail(IDFC_CREDIT_CARD_PURCHASE);
    expect(r.eventType).toBe("credit_card_purchase");
    expect(r.templateId).toBe("idfc-credit-card");
    expect(r.institution).toBe("IDFC FIRST Bank");
    expect(r.lifecycleStatus).toBe("successful");
    expect(r.amount.kind).toBe("present");
    if (r.amount.kind === "present") expect(r.amount.value.minorUnits).toBe(8500n);
    expect(r.instrument.kind).toBe("present");
    if (r.instrument.kind === "present") {
      expect(r.instrument.value.type).toBe("credit_card");
      expect(r.instrument.value.last4).toBe("2168");
    }
    // Available credit is a snapshot, never the purchase amount.
    expect(r.accountSnapshot).not.toBeNull();
    expect(r.accountSnapshot?.kind).toBe("available_credit_limit");
    expect(r.accountSnapshot?.amount.minorUnits).toBe(1401920n);
    // Opaque descriptor preserved verbatim, not turned into a merchant name.
    expect(r.descriptor.kind).toBe("present");
    if (r.descriptor.kind === "present") expect(r.descriptor.value).toBe("DM Z1QF5ZZUR");
    // Time stated in source -> IST assumed and flagged.
    expect(r.warnings).toContain("timezone_assumed_ist");
  });

  it("registry support list matches the implemented institution templates", () => {
    const institutionTemplates = GMAIL_TEMPLATE_REGISTRY.filter(
      (t) => t.evidence === "documented",
    ).map((t) => t.id);
    expect(institutionTemplates.sort()).toEqual([...SUPPORTED_INSTITUTION_TEMPLATE_IDS].sort());
    // The generic recognizer is always last.
    expect(GMAIL_TEMPLATE_REGISTRY.at(-1)?.id).toBe("generic-financial-alert");
  });
});

describe("extractFinancialEmail — event classification", () => {
  it.each([
    ["generic UPI debit", GENERIC_UPI_DEBIT, "upi_payment"],
    ["NEFT credit", NEFT_CREDIT, "neft_transfer"],
    ["IMPS transfer", IMPS_TRANSFER, "imps_transfer"],
    ["ATM withdrawal", ATM_WITHDRAWAL, "atm_withdrawal"],
    ["credit-card repayment", CREDIT_CARD_REPAYMENT, "credit_card_repayment"],
    ["refund", REFUND, "refund"],
    ["reversal", REVERSAL, "reversal"],
    ["failed payment", FAILED_PAYMENT, "failed_payment"],
    ["balance notification", BALANCE_ONLY, "balance_notification"],
    ["statement notification", STATEMENT, "statement_notification"],
    ["loan EMI", LOAN_EMI, "loan_emi"],
    ["bill reminder", BILL_REMINDER, "bill_reminder"],
    ["marketing email", MARKETING, "non_financial"],
    ["OTP email", OTP_WITH_AMOUNT, "non_financial"],
    ["amount without resolvable event", AMBIGUOUS_AMOUNT_ONLY, "ambiguous"],
    ["malformed message", MALFORMED, "non_financial"],
  ] as const)("classifies %s as %s", (_label, fixture, expected) => {
    expect(extractFinancialEmail(fixture).eventType).toBe(expected);
  });

  it("never classifies a failed payment as successful", () => {
    const r = extractFinancialEmail(FAILED_PAYMENT);
    expect(r.eventType).toBe("failed_payment");
    expect(["failed", "declined"]).toContain(r.lifecycleStatus);
    expect(r.warnings).toContain("failed_payment_not_completed");
  });

  it("keeps transfers out of income/expense semantics", () => {
    const r = extractFinancialEmail(NEFT_CREDIT);
    expect(r.eventType).toBe("neft_transfer");
    expect(r.warnings).toContain("transfer_not_income_or_expense");
    expect(r.warnings).toContain("credit_is_not_income");
  });

  it("keeps credit-card repayment distinct from a purchase", () => {
    const r = extractFinancialEmail(CREDIT_CARD_REPAYMENT);
    expect(r.eventType).toBe("credit_card_repayment");
    expect(r.warnings).toContain("liability_settlement_not_expense");
  });

  it("keeps refunds and reversals distinct from new credits", () => {
    expect(extractFinancialEmail(REFUND).warnings).toContain("refund_not_income");
    expect(extractFinancialEmail(REVERSAL).warnings).toContain("reversal_not_income");
  });

  it("treats an ATM withdrawal as cash movement with unknown purpose", () => {
    const r = extractFinancialEmail(ATM_WITHDRAWAL);
    expect(r.eventType).toBe("atm_withdrawal");
    expect(r.warnings).toContain("cash_withdrawal_purpose_unknown");
  });

  it("keeps balance snapshots out of the transaction amount", () => {
    const r = extractFinancialEmail(BALANCE_ONLY);
    expect(r.amount.kind).toBe("missing");
    expect(r.accountSnapshot?.kind).toBe("available_balance");
    expect(r.accountSnapshot?.amount.minorUnits).toBe(2500000n);
    expect(r.warnings).toContain("snapshot_is_not_transaction");
  });

  it("gives OTP content no transaction amount", () => {
    const r = extractFinancialEmail(OTP_WITH_AMOUNT);
    expect(r.eventType).toBe("non_financial");
    expect(r.amount.kind).toBe("missing");
    if (r.amount.kind === "missing") expect(r.amount.reason).toBe("not_supported");
  });
});

describe("extractFinancialEmail — evidence quality", () => {
  it("represents conflicting transaction amounts explicitly", () => {
    const r = extractFinancialEmail(CONFLICTING_AMOUNTS);
    expect(r.amount.kind).toBe("conflicting");
    if (r.amount.kind === "conflicting") expect(r.amount.values.length).toBe(2);
    expect(r.warnings).toContain("conflicting_transaction_amounts");
  });

  it("does not guess an ambiguous numeric date", () => {
    const r = extractFinancialEmail(AMBIGUOUS_DATE);
    expect(r.occurredAt.kind).toBe("missing");
    if (r.occurredAt.kind === "missing") expect(r.occurredAt.reason).toBe("not_confidently_extracted");
    expect(r.warnings).toContain("ambiguous_numeric_date");
  });

  it("preserves a non-INR currency", () => {
    const r = extractFinancialEmail(USD_PAYMENT);
    expect(r.amount.kind).toBe("present");
    if (r.amount.kind === "present") {
      expect(r.amount.value.currency).toBe("USD");
      expect(r.amount.value.minorUnits).toBe(2500n);
    }
  });

  it("captures only a masked account suffix", () => {
    const r = extractFinancialEmail(MASKED_ACCOUNT);
    expect(r.instrument.kind).toBe("present");
    if (r.instrument.kind === "present") expect(r.instrument.value.last4).toBe("1234");
  });

  it("produces the same stable reference for duplicate notifications without claiming dedupe", () => {
    const a = extractFinancialEmail(DUPLICATE_NOTIFICATION_A);
    const b = extractFinancialEmail(DUPLICATE_NOTIFICATION_B);
    expect(a.identifiers).toEqual(b.identifiers);
    // Cross-email correlation is out of scope: both are returned as separate events.
    expect(a.provenance.messageId).not.toBe(b.provenance.messageId);
  });

  it("is deterministic: same input yields an identical result", () => {
    expect(extractFinancialEmail(HDFC_UPI_DEBIT)).toEqual(extractFinancialEmail(HDFC_UPI_DEBIT));
  });

  it("scores a documented institution template above the generic recognizer", () => {
    const specific = extractFinancialEmail(HDFC_UPI_DEBIT);
    const generic = extractFinancialEmail(GENERIC_UPI_DEBIT);
    expect(specific.confidence.score).toBeGreaterThan(generic.confidence.score);
    expect(specific.confidence.reasons).toContain("institution_template_matched(+30)");
    expect(generic.confidence.reasons).toContain("generic_template(0)");
  });

  it("penalizes conflicting evidence in the confidence reasons", () => {
    const r = extractFinancialEmail(CONFLICTING_AMOUNTS);
    expect(r.confidence.reasons).toContain("amount_conflicting(-20)");
  });
});

describe("extractFinancialEmail — review-driven regressions", () => {
  it("does not treat a bare email address as a UPI payment", () => {
    const r = extractFinancialEmail(PLAIN_EMAIL_WITH_ADDRESS);
    expect(r.rail).not.toBe("upi");
    expect(r.eventType).toBe("non_financial");
  });

  it("keeps a balance notice with a UPI mention as a notification", () => {
    const r = extractFinancialEmail(BALANCE_WITH_UPI_MENTION);
    expect(r.eventType).toBe("balance_notification");
  });

  it("does not misread a merchant-received purchase payment as a card repayment", () => {
    const r = extractFinancialEmail(CARD_PURCHASE_PAYMENT_RECEIVED);
    expect(r.eventType).toBe("credit_card_purchase");
    expect(r.eventType).not.toBe("credit_card_repayment");
  });

  it("preserves a conflicting direction as evidence instead of flattening it", () => {
    const r = extractFinancialEmail(DIRECTION_CONFLICT);
    expect(r.directionEvidence.kind).toBe("conflicting");
    expect(r.warnings).toContain("direction_conflicting");
  });

  // [B5] extractInstrument() instrument-type conflict regression. See
  // fixtures.ts INSTRUMENT_TYPE_CONFLICT for the exploit this closes: before
  // this fix, a message containing both "debit card" and "credit card"
  // phrases resolved to credit_card unconditionally (the credit_card check
  // ran first with no conflict handling), silently letting a genuine
  // debit-card event bypass matchAccount()'s debit-card auto-match
  // exclusion in packages/domain/application.
  it("resolves an unambiguous debit-card purchase to debit_card", () => {
    const r = extractFinancialEmail(DEBIT_CARD_ONLY_PURCHASE);
    expect(r.instrument.kind).toBe("present");
    if (r.instrument.kind === "present") {
      expect(r.instrument.value.type).toBe("debit_card");
      expect(r.instrument.value.last4).toBe("9999");
    }
  });

  it("resolves an unambiguous credit-card purchase to credit_card", () => {
    const r = extractFinancialEmail(IDFC_CREDIT_CARD_PURCHASE);
    expect(r.instrument.kind).toBe("present");
    if (r.instrument.kind === "present") expect(r.instrument.value.type).toBe("credit_card");
  });

  it("[B5] never resolves to credit_card when a debit-card message also contains an unrelated credit-card phrase", () => {
    const r = extractFinancialEmail(INSTRUMENT_TYPE_CONFLICT);
    expect(r.instrument.kind).toBe("conflicting");
    if (r.instrument.kind === "conflicting") {
      const types = r.instrument.values.map((v) => v.type).sort();
      expect(types).toEqual(["credit_card", "debit_card"]);
      expect(r.instrument.values.every((v) => v.last4 === "9999")).toBe(true);
    }
  });

  it("[B5] flags an instrument-type conflict as a warning and a confidence penalty", () => {
    const r = extractFinancialEmail(INSTRUMENT_TYPE_CONFLICT);
    expect(r.warnings).toContain("instrument_type_conflicting");
    expect(r.confidence.reasons).toContain("instrument_type_conflicting(-10)");
  });

  it("rejects a malformed three-decimal amount rather than truncating it", () => {
    const r = extractFinancialEmail(THREE_DECIMAL_AMOUNT);
    expect(r.amount.kind).toBe("missing");
    if (r.amount.kind === "missing") expect(r.amount.reason).toBe("not_present_in_source");
  });

  it("never fabricates a suffix from a full spaced card number after a mask", () => {
    const r = extractFinancialEmail(MASK_THEN_FULL_CARD);
    expect(r.instrument.kind).toBe("missing");
  });

  it("treats a pending payment as unresolved, not non-financial", () => {
    const r = extractFinancialEmail(PENDING_PAYMENT);
    expect(r.eventType).toBe("ambiguous");
  });

  it("does not claim an institution template for marketing from that bank", () => {
    const r = extractFinancialEmail(HDFC_MARKETING);
    expect(r.templateSupport).toBe("generic");
    expect(r.eventType).toBe("non_financial");
  });

  it("captures the amount on NEFT and IMPS movements", () => {
    const neft = extractFinancialEmail(NEFT_CREDIT);
    expect(neft.amount.kind).toBe("present");
    if (neft.amount.kind === "present") expect(neft.amount.value.minorUnits).toBe(500000n);
    const imps = extractFinancialEmail(IMPS_TRANSFER);
    expect(imps.amount.kind).toBe("present");
    if (imps.amount.kind === "present") expect(imps.amount.value.minorUnits).toBe(75000n);
  });

  it("rejects a malformed comma-grouped amount instead of truncating it to Rs. 1", () => {
    const r = extractFinancialEmail({
      messageId: "fixture-comma-malformed",
      senderAddress: "alerts@example-bank.test",
      subject: "Alert",
      receivedAt: "2026-12-19T10:00:00+05:30",
      bodyText: "Rs. 1,234.567 debited from your account on 19 Dec 2026.",
    });
    expect(r.amount.kind).toBe("missing");
  });

  it("does not treat an email address as UPI even when a payment word appears", () => {
    const r = extractFinancialEmail({
      messageId: "fixture-address-payment-word",
      senderAddress: "hello@example-shop.test",
      subject: "Support",
      receivedAt: "2026-12-19T10:00:00+05:30",
      bodyText: "For payment questions contact support@example-shop.test.",
    });
    expect(r.rail).not.toBe("upi");
    expect(r.eventType).toBe("non_financial");
  });

  it("extracts amount/date/account-suffix from text equivalent to a stripped HTML template", () => {
    // See fixtures.ts for why this is plain text here: the raw-HTML source
    // and the stripping step are exercised in domain-infra's
    // gmailApiClient.test.ts; this confirms extractFinancialEmail reads
    // the stripper's output correctly.
    const r = extractFinancialEmail(HTML_TEMPLATED_UPI_DEBIT);
    expect(r.eventType).toBe("upi_payment");
    expect(r.rail).toBe("upi");
    expect(r.direction).toBe("debit");
    expect(r.amount.kind).toBe("present");
    if (r.amount.kind === "present") {
      expect(r.amount.value.minorUnits).toBe(35000n);
      expect(r.amount.value.currency).toBe("INR");
    }
    expect(r.instrument.kind).toBe("present");
    if (r.instrument.kind === "present") expect(r.instrument.value.last4).toBe("7788");
    expect(r.occurredAt.kind).toBe("present");
    if (r.occurredAt.kind === "present") expect(r.occurredAt.value).toBe("2026-12-20");
    expect(r.identifiers).toContainEqual({ type: "upi_ref", value: "112233445566" });
  });

  it("keeps a promotional message with an amount unresolved instead of asserting a payment", () => {
    const r = extractFinancialEmail({
      messageId: "fixture-marketing-amount",
      senderAddress: "offers@example-bank.test",
      subject: "Offer",
      receivedAt: "2026-12-19T10:00:00+05:30",
      bodyText:
        "Get 5% cashback! Rs.500 debited via UPI. Apply now for a limited period offer!",
    });
    expect(r.eventType).toBe("ambiguous");
    expect(r.warnings).toContain("ambiguous_event_unresolved");
    expect(r.confidence.reasons.join(" ")).toContain("non_transaction_content");
  });
});

describe("money and date primitives", () => {
  it("converts decimal strings to minor units exactly, never via float", () => {
    expect(decimalToMinorUnits("1,234.56")).toBe(123456n);
    expect(decimalToMinorUnits("20")).toBe(2000n);
    expect(decimalToMinorUnits("0.5")).toBe(50n);
    expect(decimalToMinorUnits("0.1")).toBe(10n);
    expect(decimalToMinorUnits("0.2")).toBe(20n);
    // 0.1 + 0.2 in minor units is exact.
    expect(decimalToMinorUnits("0.1")! + decimalToMinorUnits("0.2")!).toBe(30n);
    expect(decimalToMinorUnits("12.345")).toBeNull();
    expect(decimalToMinorUnits("abc")).toBeNull();
  });

  it("parses explicit date forms", () => {
    const one = (text: string) => findDates(text)[0]?.value;
    expect(one("on 11 December 2026")).toBe("2026-12-11");
    expect(one("on 2026-12-11")).toBe("2026-12-11");
    expect(one("on December 11, 2026")).toBe("2026-12-11");
    // Unambiguous numeric forms are resolved by the >12 component.
    expect(one("on 25/12/2026")).toBe("2026-12-25");
    expect(one("on 12/25/2026")).toBe("2026-12-25");
    // Both components <= 12: never guessed.
    const ambiguous = findDates("on 11/12/2026")[0];
    expect(ambiguous?.ambiguous).toBe(true);
  });

  it("attaches a stated time and flags the assumed IST timezone", () => {
    const d = findDates("01 Dec 2026 at 7:44 PM")[0];
    expect(d?.value).toBe("2026-12-01T19:44+05:30");
    expect(d?.timeAssumedIst).toBe(true);
  });
});
