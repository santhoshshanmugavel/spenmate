import { describe, it, expect } from "vitest";
import { isLikelyFinancialSender } from "./parse.js";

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
