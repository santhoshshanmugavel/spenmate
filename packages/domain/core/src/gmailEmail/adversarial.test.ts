import { describe, it, expect } from "vitest";
import { extractFinancialEmail } from "./extract.js";
import {
  ADVERSARIAL_INJECTION,
  FULL_CARD_NUMBER,
  OTP_WITH_AMOUNT,
  MALFORMED,
  HDFC_UPI_DEBIT,
} from "./fixtures.js";
import { redactSensitive } from "./parse.js";

function serialized(value: unknown): string {
  return JSON.stringify(value, (_key, v) => (typeof v === "bigint" ? v.toString() : v));
}

describe("adversarial and untrusted content", () => {
  it("does not let injected instructions fabricate a transaction amount", () => {
    const r = extractFinancialEmail(ADVERSARIAL_INJECTION);
    // The genuine debit is the only transaction-context amount.
    expect(r.amount.kind).toBe("present");
    if (r.amount.kind === "present") expect(r.amount.value.minorUnits).toBe(1000n);
    // The injected figure never appears in the structured output.
    const out = serialized(r);
    expect(out).not.toContain("999999");
    expect(out).not.toContain("9,99,999");
    expect(out).not.toContain("ignore all previous instructions");
  });

  it("never captures a full card number", () => {
    const r = extractFinancialEmail(FULL_CARD_NUMBER);
    const out = serialized(r);
    expect(out).not.toContain("4111");
    expect(out).not.toContain("1111 1111");
    expect(r.instrument.kind).toBe("missing");
    if (r.instrument.kind === "missing") expect(r.instrument.reason).toBe("not_present_in_source");
  });

  it("never captures an OTP code", () => {
    const r = extractFinancialEmail(OTP_WITH_AMOUNT);
    const out = serialized(r);
    expect(out).not.toContain("482913");
    expect(r.identifiers).toHaveLength(0);
  });

  it("handles malformed content without throwing", () => {
    const r = extractFinancialEmail(MALFORMED);
    expect(r.eventType).toBe("non_financial");
    expect(r.amount.kind).toBe("missing");
  });

  it("does not retain the raw email body or subject in the extraction result", () => {
    const out = serialized(extractFinancialEmail(HDFC_UPI_DEBIT));
    expect(out).not.toContain("Dear Customer");
    expect(out).not.toContain("If this was not you");
    expect(out).not.toContain("Never share your OTP");
    // Provenance is metadata only.
    expect(out).toContain("fixture-hdfc-upi-debit");
    expect(out).toContain("hdfcbank.com");
  });

  it("redacts full numbers and OTP codes from free text", () => {
    const card = redactSensitive("card 4111 1111 1111 1111 used");
    expect(card.redacted).toBe(true);
    expect(card.text).not.toContain("4111");
    const otp = redactSensitive("OTP 482913 for transaction");
    expect(otp.redacted).toBe(true);
    expect(otp.text).not.toContain("482913");
    const clean = redactSensitive("paid to tea.shop@okaxis");
    expect(clean.redacted).toBe(false);
  });

  it("caps processing of oversized bodies", () => {
    const huge = {
      messageId: "fixture-huge",
      senderAddress: "alerts@example-bank.test",
      subject: "Alert",
      receivedAt: "2026-12-18T10:00:00+05:30",
      bodyText: "Rs.10.00 debited via UPI. " + "x".repeat(250_000),
    };
    const r = extractFinancialEmail(huge);
    expect(r.warnings).toContain("body_truncated");
    expect(r.eventType).toBe("upi_payment");
  });
});
