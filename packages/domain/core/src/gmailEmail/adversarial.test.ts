import { describe, it, expect } from "vitest";
import { extractFinancialEmail } from "./extract.js";
import {
  ADVERSARIAL_INJECTION,
  FULL_CARD_NUMBER,
  OTP_WITH_AMOUNT,
  MALFORMED,
  HDFC_UPI_DEBIT,
} from "./fixtures.js";
import { redactSensitive, extractRail, extractCounterparty, MAX_BODY_LENGTH } from "./parse.js";
import { findAmounts } from "./amount.js";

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
    const start = performance.now();
    const r = extractFinancialEmail(huge);
    const elapsed = performance.now() - start;
    expect(r.warnings).toContain("body_truncated");
    expect(r.eventType).toBe("upi_payment");
    // Previously ~78-86s due to quadratic regex backtracking on the
    // untruncated tail; now bounded by MAX_BODY_LENGTH + bounded regex
    // quantifiers. Generous ceiling, but orders of magnitude below the
    // previous blowup.
    expect(elapsed).toBeLessThan(500);
  });

  it("extractRail's VPA-shaped detection stays linear on a long run with no '@'", () => {
    // Letters only, no "@" and no digits: isolates the vpaShaped regex
    // (amountLike's second alternative requires a leading digit, so it
    // fails immediately at every position regardless of this fix).
    const adversarial = "a".repeat(150_000);
    const start = performance.now();
    const rail = extractRail(adversarial);
    const elapsed = performance.now() - start;
    expect(rail).toBe("unknown");
    expect(elapsed).toBeLessThan(500);
  });

  it("extractRail's amount-like detection stays linear on a long digit run with no trailing decimal", () => {
    // A huge digit/comma run that never reaches ".XX": isolates amountLike's
    // second alternative (no currency symbol/word, so the first alternative
    // never matches; no "@" or letters, so vpaShaped is irrelevant here).
    const adversarial = "1,".repeat(75_000) + "1";
    const start = performance.now();
    const rail = extractRail(adversarial);
    const elapsed = performance.now() - start;
    expect(rail).toBe("unknown");
    expect(elapsed).toBeLessThan(500);
  });

  it("amount.ts's suffix regex stays linear on a long digit run with no trailing currency token", () => {
    const adversarial = "1,".repeat(75_000) + "1";
    const start = performance.now();
    const amounts = findAmounts(adversarial);
    const elapsed = performance.now() - start;
    expect(amounts).toEqual([]);
    expect(elapsed).toBeLessThan(500);
  });

  it("stays fast on many repeated near-matching VPA/amount patterns packed into one body, not just a single long uniform run", () => {
    // A different adversarial shape from the single-character-repeat tests
    // above: many short almost-but-not-quite-valid fragments (a VPA-shaped
    // handle immediately followed by an amount-shaped token, neither
    // resolving to a real match) stress the regex engine with many partial-
    // match/backtrack-restart cycles rather than one long failing scan.
    const unit = "user123@bankk Rs.99.99 not-quite-valid ";
    const body = unit.repeat(Math.ceil(MAX_BODY_LENGTH / unit.length) * 3).slice(0, MAX_BODY_LENGTH * 3);
    const start = performance.now();
    const r = extractFinancialEmail({
      messageId: "fixture-repeated-near-matches",
      senderAddress: "alerts@example-bank.test",
      subject: "Alert",
      receivedAt: "2026-12-26T10:00:00+05:30",
      bodyText: body,
    });
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(500);
    // Every amount in the body is attached to a VPA-shaped handle, not a
    // currency-marker prefix/suffix findAmounts requires, so none resolve.
    expect(r.amount.kind).toBe("missing");
  });

  it("extractCounterparty's vpa regex stays linear when its prefix word repeats densely (permanent regression guard)", () => {
    // vpa (unlike vpaShaped) is deliberately left with an unbounded local-
    // part shape, because it is gated by a mandatory literal prefix
    // ("to"/"from"/"paid to"/"towards") that the expensive scan can only
    // start after — see the comment above extractCounterparty in parse.ts.
    // This proves that reasoning empirically, and guards against a future
    // edit (e.g. copying this pattern elsewhere, or removing the prefix
    // requirement) silently reintroducing the vpaShaped bug class here.
    const unit = "towards abc ";
    const adversarial = unit.repeat(Math.ceil(550_000 / unit.length));
    const start = performance.now();
    const result = extractCounterparty(adversarial);
    const elapsed = performance.now() - start;
    expect(result.kind).toBe("missing");
    expect(elapsed).toBeLessThan(500);
  });

  it("extractCounterparty's labelledVpa regex stays linear when its 'VPA' prefix repeats densely (permanent regression guard)", () => {
    // Same reasoning as the test above, for the "VPA"-prefixed sibling
    // regex. See the comment above extractCounterparty in parse.ts.
    const unit = "VPA:x";
    const adversarial = unit.repeat(Math.ceil(550_000 / unit.length));
    const start = performance.now();
    const result = extractCounterparty(adversarial);
    const elapsed = performance.now() - start;
    expect(result.kind).toBe("missing");
    expect(elapsed).toBeLessThan(500);
  });
});
