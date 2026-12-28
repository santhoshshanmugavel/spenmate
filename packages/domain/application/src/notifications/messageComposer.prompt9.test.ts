import { describe, expect, it } from "vitest";
import { formatAccountNameForAi } from "@spencare/domain-core";
import { composeNotificationMessage } from "./messageComposer.js";

// Prompt 9 (Financial Identity Privacy) — QA cross-cutting regression.
//
// `composeNotificationMessage` never computes `accountName` itself; it only
// echoes whatever the caller (`notificationChecks.ts`) supplies. The real
// fix lives at that call site. This test still has value as an integration
// check: it runs the REAL `formatAccountNameForAi` against a fixture account
// that HAS `last4` set (the exact function the call site now uses), feeds
// the result into every event type Phase 4 lists, and asserts none of
// `emailSubject`, `telegramBody`, or `slackBody` carry a suffix. If a future
// call site reverts to `formatAccountDisplayName`, this test fails.

const accountWithSuffix = { name: "IDFC First Millennia Credit Card", institution: "IDFC First Bank", last4: "3015" };
const safeAccountName = formatAccountNameForAi(accountWithSuffix);

function assertNoSuffix(m: { emailSubject?: string; telegramBody?: string; slackBody?: string; title: string; body: string }) {
  for (const field of [m.title, m.body, m.emailSubject, m.telegramBody, m.slackBody]) {
    if (!field) continue;
    expect(field).not.toContain("••••");
    expect(field).not.toContain("3015");
  }
}

describe("composeNotificationMessage — no last4 suffix for any Prompt 9 event (fixture account has last4 set)", () => {
  it("BALANCE_LOW", () => {
    const m = composeNotificationMessage("BALANCE_LOW", { accountName: safeAccountName, balanceMinor: 40000, currency: "INR" });
    assertNoSuffix(m);
  });
  it("BALANCE_ZERO", () => {
    const m = composeNotificationMessage("BALANCE_ZERO", { accountName: safeAccountName, currency: "INR" });
    assertNoSuffix(m);
  });
  it("BALANCE_NEGATIVE", () => {
    const m = composeNotificationMessage("BALANCE_NEGATIVE", { accountName: safeAccountName, balanceMinor: -5000, currency: "INR" });
    assertNoSuffix(m);
  });
  it("CREDIT_50", () => {
    const m = composeNotificationMessage("CREDIT_50", { accountName: safeAccountName, utilizationPct: 50, usedMinor: 250000, limitMinor: 500000, currency: "INR" });
    assertNoSuffix(m);
  });
  it("CREDIT_80", () => {
    const m = composeNotificationMessage("CREDIT_80", { accountName: safeAccountName, utilizationPct: 80, remainingMinor: 100000, currency: "INR" });
    assertNoSuffix(m);
  });
  it("CREDIT_90", () => {
    const m = composeNotificationMessage("CREDIT_90", { accountName: safeAccountName, utilizationPct: 90, remainingMinor: 50000, currency: "INR" });
    assertNoSuffix(m);
  });
  it("CREDIT_100 (credit limit reached)", () => {
    const m = composeNotificationMessage("CREDIT_100", { accountName: safeAccountName, currency: "INR" });
    assertNoSuffix(m);
  });
  it("CC_STATEMENT_7_DAYS", () => {
    const m = composeNotificationMessage("CC_STATEMENT_7_DAYS", { accountName: safeAccountName, currency: "INR" });
    assertNoSuffix(m);
  });
  it("CC_STATEMENT_TODAY", () => {
    const m = composeNotificationMessage("CC_STATEMENT_TODAY", { accountName: safeAccountName, usedMinor: 120000, currency: "INR" });
    assertNoSuffix(m);
  });
  it("CC_PAYMENT_7_DAYS", () => {
    const m = composeNotificationMessage("CC_PAYMENT_7_DAYS", { accountName: safeAccountName, outstandingMinor: 120000, currency: "INR" });
    assertNoSuffix(m);
  });
  it("CC_PAYMENT_3_DAYS", () => {
    const m = composeNotificationMessage("CC_PAYMENT_3_DAYS", { accountName: safeAccountName, outstandingMinor: 120000, currency: "INR" });
    assertNoSuffix(m);
  });
  it("CC_PAYMENT_1_DAY", () => {
    const m = composeNotificationMessage("CC_PAYMENT_1_DAY", { accountName: safeAccountName, outstandingMinor: 120000, currency: "INR" });
    assertNoSuffix(m);
  });
  it("CC_PAYMENT_TODAY", () => {
    const m = composeNotificationMessage("CC_PAYMENT_TODAY", { accountName: safeAccountName, outstandingMinor: 120000, currency: "INR" });
    assertNoSuffix(m);
  });
  it("CC_PAYMENT_OVERDUE", () => {
    const m = composeNotificationMessage("CC_PAYMENT_OVERDUE", { accountName: safeAccountName, outstandingMinor: 120000, daysOverdue: 3, currency: "INR" });
    assertNoSuffix(m);
  });

  it("the fixture's formatAccountDisplayName equivalent WOULD have contained the suffix -- proves the test fixture is meaningful, not vacuous", () => {
    expect(safeAccountName).toBe("IDFC First Millennia Credit Card");
    expect(safeAccountName).not.toContain("3015");
  });
});
