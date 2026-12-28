import { describe, it, expect } from "vitest";
import { isLikelyFinancialSender, extractEmailFromHeader } from "./parse.js";

describe("isLikelyFinancialSender", () => {
  // -------------------------------------------------------------------------
  // Known non-financial domains (must return false)
  // -------------------------------------------------------------------------
  it.each([
    "user@gmail.com",
    "user@yahoo.com",
    "user@hotmail.com",
    "user@outlook.com",
    "user@icloud.com",
    "user@protonmail.com",
    "notifications@linkedin.com",
    "noreply@github.com",
    "noreply@noreply.github.com",
    "user@facebook.com",
  ])("returns false for non-financial sender: %s", (sender) => {
    expect(isLikelyFinancialSender(sender)).toBe(false);
  });

  // -------------------------------------------------------------------------
  // Known Indian financial institution domains (must return true)
  // -------------------------------------------------------------------------
  it.each([
    "alerts@hdfcbank.com",
    "noreply@icicibank.com",
    "creditcard@axisbank.com",
    "netbanking@kotak.com",
    "alerts@kotakbank.com",
    "notifications@paytm.com",
    "alerts@phonepe.com",
    "noreply@razorpay.com",
    "statements@amex.com",
    "alerts@citibank.com",
    "noreply@sbi.co.in",
  ])("returns true for known financial sender: %s", (sender) => {
    expect(isLikelyFinancialSender(sender)).toBe(true);
  });

  // -------------------------------------------------------------------------
  // Financial keyword in domain (must return true)
  // -------------------------------------------------------------------------
  it.each([
    "alerts@mybank.example.com",
    "noreply@easypay.in",
    "tx@upigateway.in",
    "txn@fintech-startup.io",
    "statements@creditapp.com",
    "alerts@debitcard-service.com",
    "noreply@moneymanager.app",
    "txn@cashback.site",
    "noreply@walletservice.com",
    "alerts@loanplatform.in",
    "notify@mfund.com",
  ])("returns true for financial-keyword domain: %s", (sender) => {
    expect(isLikelyFinancialSender(sender)).toBe(true);
  });

  // -------------------------------------------------------------------------
  // Permissive default: unknown domains pass through
  // -------------------------------------------------------------------------
  it("returns true for unknown domain (permissive-by-default)", () => {
    expect(isLikelyFinancialSender("alerts@someunknowncorp.com")).toBe(true);
    expect(isLikelyFinancialSender("noreply@customdomain.in")).toBe(true);
  });

  // -------------------------------------------------------------------------
  // Edge cases
  // -------------------------------------------------------------------------
  it("returns false for empty string", () => {
    expect(isLikelyFinancialSender("")).toBe(false);
  });

  it("accepts a bare domain (no @ character)", () => {
    expect(isLikelyFinancialSender("hdfcbank.com")).toBe(true);
    expect(isLikelyFinancialSender("gmail.com")).toBe(false);
  });

  it("is case-insensitive", () => {
    expect(isLikelyFinancialSender("Alerts@HDFCBank.COM")).toBe(true);
    expect(isLikelyFinancialSender("user@GMAIL.COM")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// RFC 2822 display-name format (From: header values from Gmail API)
// These are the real formats returned by getGmailMessageMetadata.
// ---------------------------------------------------------------------------

describe("isLikelyFinancialSender — display-name From: header format", () => {
  it("accepts known bank with display-name: 'HDFC Bank Alerts <alerts@hdfcbank.com>'", () => {
    expect(isLikelyFinancialSender("HDFC Bank Alerts <alerts@hdfcbank.com>")).toBe(true);
  });

  it("accepts known bank with quoted display-name: '\"IDFC First Bank\" <noreply@idfcfirstbank.com>'", () => {
    expect(isLikelyFinancialSender('"IDFC First Bank" <noreply@idfcfirstbank.com>')).toBe(true);
  });

  it("correctly skips personal gmail.com sender in display-name format", () => {
    // Without the fix, 'gmail.com>' would not match skipDomains.
    expect(isLikelyFinancialSender("My Friend <friend@gmail.com>")).toBe(false);
  });

  it("correctly skips personal yahoo.com sender in display-name format", () => {
    expect(isLikelyFinancialSender("Someone <user@yahoo.com>")).toBe(false);
  });

  it("accepts financial keyword domain in display-name format", () => {
    expect(isLikelyFinancialSender("My Bank <noreply@mybank.example.com>")).toBe(true);
  });

  it("accepts unknown domain in display-name format (permissive)", () => {
    expect(isLikelyFinancialSender("Acme Corp <noreply@acmecorp.in>")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// extractEmailFromHeader
// ---------------------------------------------------------------------------

describe("extractEmailFromHeader", () => {
  it("returns simple address unchanged", () => {
    expect(extractEmailFromHeader("alerts@hdfcbank.com")).toBe("alerts@hdfcbank.com");
  });

  it("strips display name without quotes", () => {
    expect(extractEmailFromHeader("HDFC Bank Alerts <alerts@hdfcbank.com>")).toBe("alerts@hdfcbank.com");
  });

  it("strips quoted display name", () => {
    expect(extractEmailFromHeader('"IDFC First Bank" <noreply@idfcfirstbank.com>')).toBe("noreply@idfcfirstbank.com");
  });

  it("handles empty angle brackets", () => {
    expect(extractEmailFromHeader("<>")).toBe("");
  });

  it("handles trailing whitespace inside angles", () => {
    expect(extractEmailFromHeader("Name < alerts@hdfcbank.com >")).toBe("alerts@hdfcbank.com");
  });

  it("returns trimmed string when no angle brackets", () => {
    expect(extractEmailFromHeader("  alerts@hdfcbank.com  ")).toBe("alerts@hdfcbank.com");
  });

  it("stays fast on a 400,000-char header value with '<' but no '>' (regression guard)", () => {
    // Previously O(n^2): an unbounded `[^>]*` followed by a required `>`
    // that may be entirely absent backtracks quadratically at every "<" in
    // the input. This runs on raw, uncapped From: header text at the
    // metadata stage, before any body-length cap applies.
    const adversarial = "<".repeat(400_000);
    const start = performance.now();
    const result = extractEmailFromHeader(adversarial);
    const elapsed = performance.now() - start;
    expect(typeof result).toBe("string");
    expect(elapsed).toBeLessThan(500);
  });

  it("isLikelyFinancialSender also stays fast on the same adversarial header", () => {
    const adversarial = "<".repeat(400_000);
    const start = performance.now();
    const result = isLikelyFinancialSender(adversarial);
    const elapsed = performance.now() - start;
    expect(typeof result).toBe("boolean");
    expect(elapsed).toBeLessThan(500);
  });
});

// ---------------------------------------------------------------------------
// normalizeEmailEvidence — senderDomain correctness with display-name headers
// ---------------------------------------------------------------------------

describe("normalizeEmailEvidence — senderDomain from display-name headers", () => {
  // Import normalizeEmailEvidence to verify senderDomain is correctly extracted
  // when the senderAddress contains display-name format (real Gmail API format).
  it("produces correct senderDomain for display-name format (regression for '>' bug)", async () => {
    const { normalizeEmailEvidence } = await import("./templates.js");
    const result = normalizeEmailEvidence({
      messageId: "m1",
      senderAddress: "HDFC Bank Alerts <alerts@hdfcbank.com>",
      subject: "Alert",
      receivedAt: "2026-12-20T10:00:00Z",
      bodyText: "Test",
    });
    expect(result.senderDomain).toBe("hdfcbank.com");
    expect(result.senderDomain).not.toContain(">");
  });

  it("produces correct senderDomain for simple email address (unchanged)", async () => {
    const { normalizeEmailEvidence } = await import("./templates.js");
    const result = normalizeEmailEvidence({
      messageId: "m2",
      senderAddress: "no-reply@idfcfirstbank.com",
      subject: "Alert",
      receivedAt: "2026-12-20T10:00:00Z",
      bodyText: "Test",
    });
    expect(result.senderDomain).toBe("idfcfirstbank.com");
  });
});
