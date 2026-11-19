import { describe, it, expect } from "vitest";
import {
  composeNotificationMessage,
  isFinanciallySensitiveEvent,
  type NotificationEventType,
} from "./messageComposer";

/**
 * Phase 0 — centralized privacy policy for notifications.
 *
 * These tests pin TWO things:
 *   1. When privacyMode is OFF the existing detailed templates render
 *      exactly as before (regression safety for every live category).
 *   2. When privacyMode is ON every financial event is replaced with a
 *      short, generic template that contains NO amounts and NO entity
 *      names, while security + integration events remain detailed.
 *
 * If any new financial event type is added without a private template,
 * the "sweep: every financial event has a private variant" test below
 * will fail -- so the test is the forcing function that future-you
 * doesn't ship a leak.
 */

describe("isFinanciallySensitiveEvent", () => {
  it("flags financial events as masked", () => {
    expect(isFinanciallySensitiveEvent("GOAL_CONTRIBUTION")).toBe(true);
    expect(isFinanciallySensitiveEvent("COMMITMENT_1_DAY")).toBe(true);
    expect(isFinanciallySensitiveEvent("CC_PAYMENT_OVERDUE")).toBe(true);
    // Summaries are NOT masked — they need real data to be useful
    expect(isFinanciallySensitiveEvent("DAILY_SUMMARY")).toBe(false);
    expect(isFinanciallySensitiveEvent("WEEKLY_SUMMARY")).toBe(false);
    expect(isFinanciallySensitiveEvent("MONTHLY_SUMMARY")).toBe(false);
  });

  it("exempts security + integration events", () => {
    expect(isFinanciallySensitiveEvent("SECURITY_NEW_LOGIN")).toBe(false);
    expect(isFinanciallySensitiveEvent("SECURITY_PASSWORD_CHANGED")).toBe(false);
    expect(isFinanciallySensitiveEvent("SECURITY_2FA_CHANGED")).toBe(false);
    expect(isFinanciallySensitiveEvent("GMAIL_CONNECTED")).toBe(false);
    expect(isFinanciallySensitiveEvent("GMAIL_CONNECTION_ERROR")).toBe(false);
    expect(isFinanciallySensitiveEvent("MCP_CONNECTED")).toBe(false);
    expect(isFinanciallySensitiveEvent("MCP_REVOKED")).toBe(false);
  });
});

describe("composeNotificationMessage — privacy OFF regression", () => {
  it("renders the detailed GOAL_CONTRIBUTION template (amount + name)", () => {
    const m = composeNotificationMessage("GOAL_CONTRIBUTION", {
      goalName: "Emergency Fund",
      contributionMinor: 2000000,
      progressPct: 42,
      currency: "INR",
    });
    expect(m.title).toBe("Emergency Fund progress");
    expect(m.body).toContain("₹20,000");
    expect(m.body).toContain("Emergency Fund");
  });

  it("renders the detailed BUDGET_80 template", () => {
    const m = composeNotificationMessage("BUDGET_80", {
      budgetName: "Food",
      spentMinor: 800000,
      limitMinor: 1000000,
      daysLeft: 5,
      currency: "INR",
    });
    expect(m.body).toContain("₹8,000");
    expect(m.body).toContain("Food");
  });

  it("renders the detailed COMMITMENT_1_DAY template", () => {
    const m = composeNotificationMessage("COMMITMENT_1_DAY", {
      commitmentName: "Netflix",
      amountMinor: 64900,
      reservedMinor: 64900,
      currency: "INR",
    });
    expect(m.title).toBe("Netflix due tomorrow");
    expect(m.body).toContain("₹649");
  });

  it("renders the detailed CC_PAYMENT_OVERDUE template", () => {
    const m = composeNotificationMessage("CC_PAYMENT_OVERDUE", {
      accountName: "HDFC",
      outstandingMinor: 1234500,
      daysOverdue: 3,
      currency: "INR",
    });
    expect(m.body).toContain("HDFC");
    expect(m.body).toContain("₹12,345");
  });

  it("renders the detailed DAILY_SUMMARY telegramBody with amounts", () => {
    const m = composeNotificationMessage("DAILY_SUMMARY", {
      spentMinor: 150000,
      incomeMinor: 500000,
      netMinor: 350000,
      transactionCount: 4,
      topCategoryName: "Food",
      insight: null,
      hasActivity: true,
      currency: "INR",
    });
    expect(m.telegramBody).toContain("₹1,500");
    expect(m.telegramBody).toContain("₹5,000");
  });
});

describe("composeNotificationMessage — privacy ON masking", () => {
  it("masks GOAL_CONTRIBUTION: amount hidden, goal name shown", () => {
    const m = composeNotificationMessage(
      "GOAL_CONTRIBUTION",
      {
        goalName: "Emergency Fund",
        contributionMinor: 2000000,
        progressPct: 42,
        currency: "INR",
      },
      { privacyMode: true },
    );
    expect(m.title).toBe("Emergency Fund contribution recorded");
    expect(m.body).not.toMatch(/₹|20,000/);
    expect(m.body).toContain("Emergency Fund");
  });

  it("masks BUDGET_80: no amount, no budget name", () => {
    const m = composeNotificationMessage(
      "BUDGET_80",
      {
        budgetName: "Food",
        spentMinor: 800000,
        limitMinor: 1000000,
        daysLeft: 5,
        currency: "INR",
      },
      { privacyMode: true },
    );
    expect(m.body).not.toMatch(/₹|8,000|Food/);
  });

  it("masks COMMITMENT_1_DAY: amount hidden, commitment name shown", () => {
    const m = composeNotificationMessage(
      "COMMITMENT_1_DAY",
      {
        commitmentName: "Netflix",
        amountMinor: 64900,
        reservedMinor: 64900,
        currency: "INR",
      },
      { privacyMode: true },
    );
    expect(m.body).not.toMatch(/₹|649/);
    expect(m.body).toContain("Netflix");
  });

  it("masks COMMITMENT_SHORTFALL: amount hidden, commitment name shown", () => {
    const m = composeNotificationMessage(
      "COMMITMENT_SHORTFALL",
      {
        commitmentName: "Netflix",
        amountMinor: 64900,
        reservedMinor: 0,
        dueDateIso: "2026-12-01",
        currency: "INR",
      },
      { privacyMode: true },
    );
    expect(m.body).not.toMatch(/₹|649/);
    expect(m.body).toContain("Netflix");
  });

  it("masks CC_PAYMENT_OVERDUE: no amount, no account name", () => {
    const m = composeNotificationMessage(
      "CC_PAYMENT_OVERDUE",
      {
        accountName: "HDFC",
        outstandingMinor: 1234500,
        daysOverdue: 3,
        currency: "INR",
      },
      { privacyMode: true },
    );
    expect(m.body).not.toMatch(/₹|12,345|HDFC/);
  });

  it("masks BALANCE_LOW: no account name, no amount", () => {
    const m = composeNotificationMessage(
      "BALANCE_LOW",
      {
        accountName: "SBI Savings",
        balanceMinor: 100000,
        currency: "INR",
      },
      { privacyMode: true },
    );
    expect(m.body).not.toMatch(/₹|1,000|SBI/);
  });

  it("masks PLAN_ITEM_DUE_TODAY: no amount, no plan or item name", () => {
    const m = composeNotificationMessage(
      "PLAN_ITEM_DUE_TODAY",
      {
        planName: "Diwali",
        itemName: "Clothes",
        amountMinor: 1000000,
        isCommitted: true,
        currency: "INR",
      },
      { privacyMode: true },
    );
    expect(m.body).not.toMatch(/₹|10,000|Diwali|Clothes/);
  });

  it("DAILY_SUMMARY with privacyMode still shows real amounts (summaries are never masked)", () => {
    const m = composeNotificationMessage(
      "DAILY_SUMMARY",
      {
        spentMinor: 150000,
        incomeMinor: 500000,
        netMinor: 350000,
        transactionCount: 4,
        topCategoryName: "Food",
        insight: "Lunch spending was high",
        hasActivity: true,
        currency: "INR",
      },
      { privacyMode: true },
    );
    // Summaries must always include actual data — generic text is useless
    expect(m.body).toMatch(/₹/);
    expect(m.body).toContain("1,500");
    const tgText = m.telegramBody ?? m.body;
    expect(tgText).toContain("Food");
  });
});

describe("composeNotificationMessage — privacy ON does NOT mask security/integration", () => {
  it("leaves SECURITY_NEW_LOGIN intact (location may be present)", () => {
    const m = composeNotificationMessage(
      "SECURITY_NEW_LOGIN",
      { location: "Bengaluru" },
      { privacyMode: true },
    );
    expect(m.title).toBe("New sign-in to Spencare");
    expect(m.body).toContain("Bengaluru");
  });

  it("leaves SECURITY_PASSWORD_CHANGED intact", () => {
    const m = composeNotificationMessage(
      "SECURITY_PASSWORD_CHANGED",
      {},
      { privacyMode: true },
    );
    expect(m.title).toBe("Password changed");
  });

  it("leaves GMAIL_CONNECTED intact", () => {
    const m = composeNotificationMessage("GMAIL_CONNECTED", {}, { privacyMode: true });
    expect(m.title).toBe("Gmail connected");
  });

  it("leaves MCP_CONNECTED intact (client name allowed)", () => {
    const m = composeNotificationMessage(
      "MCP_CONNECTED",
      { clientName: "Claude" },
      { privacyMode: true },
    );
    expect(m.body).toContain("Claude");
  });
});

describe("composeNotificationMessage — DAILY_SUMMARY emailSubject", () => {
  it("produces date-specific emailSubject when formattedDate provided", () => {
    const m = composeNotificationMessage("DAILY_SUMMARY", {
      spentMinor: 150000,
      incomeMinor: 0,
      netMinor: -150000,
      transactionCount: 2,
      topCategoryName: null,
      insight: null,
      hasActivity: true,
      currency: "INR",
      formattedDate: "19 November",
      categoryBreakdown: [],
      topExpenses: [],
      topIncomes: [],
      expenseCount: 2,
      incomeCount: 0,
    });
    expect(m.emailSubject).toBe("Your money update — 19 November");
  });

  it("falls back to 'Your daily summary' when formattedDate absent", () => {
    const m = composeNotificationMessage("DAILY_SUMMARY", {
      spentMinor: 150000, incomeMinor: 0, netMinor: -150000,
      transactionCount: 1, topCategoryName: null, insight: null,
      hasActivity: true, currency: "INR",
    });
    expect(m.emailSubject).toBe("Your daily summary");
  });

  it("no-activity state produces 'No activity today' emailSubject with date", () => {
    const m = composeNotificationMessage("DAILY_SUMMARY", {
      spentMinor: 0, incomeMinor: 0, netMinor: 0,
      transactionCount: 0, topCategoryName: null, insight: null,
      hasActivity: false, currency: "INR",
      formattedDate: "19 November",
      categoryBreakdown: [], topExpenses: [], topIncomes: [],
      expenseCount: 0, incomeCount: 0,
    });
    expect(m.emailSubject).toBe("No activity today — 19 November");
  });
});

describe("composeNotificationMessage — Telegram HTML escaping", () => {
  it("escapes < > & \" in budgetName for telegramBody", () => {
    const m = composeNotificationMessage("BUDGET_50", {
      budgetName: 'Food & <Fun> "stuff"',
      spentMinor: 500000,
      limitMinor: 1000000,
      daysLeft: 10,
      currency: "INR",
    });
    expect(m.telegramBody).toContain("Food &amp; &lt;Fun&gt; &quot;stuff&quot;");
    expect(m.telegramBody).not.toContain("<Fun>");
  });

  it("escapes accountName in BALANCE_LOW telegramBody", () => {
    const m = composeNotificationMessage("BALANCE_LOW", {
      accountName: "SBI <Savings> & More",
      balanceMinor: 100000,
      currency: "INR",
    });
    expect(m.telegramBody).toContain("SBI &lt;Savings&gt; &amp; More");
    expect(m.telegramBody).not.toContain("<Savings>");
  });

  it("escapes goalName in GOAL_CONTRIBUTION telegramBody", () => {
    const m = composeNotificationMessage("GOAL_CONTRIBUTION", {
      goalName: "Emergency <Fund> & Retirement",
      contributionMinor: 100000,
      progressPct: 10,
      currency: "INR",
    });
    expect(m.telegramBody).toContain("Emergency &lt;Fund&gt; &amp; Retirement");
  });

  it("escapes commitmentName in COMMITMENT_1_DAY telegramBody", () => {
    const m = composeNotificationMessage("COMMITMENT_1_DAY", {
      commitmentName: 'Netflix & <Chill>',
      amountMinor: 64900,
      reservedMinor: 64900,
      currency: "INR",
    });
    expect(m.telegramBody).toContain("Netflix &amp; &lt;Chill&gt;");
    expect(m.telegramBody).not.toContain("<Chill>");
  });

  it("escapes merchant in TRANSACTION_LARGE telegramBody", () => {
    const m = composeNotificationMessage("TRANSACTION_LARGE", {
      amountMinor: 5000000,
      merchant: "Big<Corp> & Sons",
      currency: "INR",
    });
    expect(m.telegramBody).toContain("Big&lt;Corp&gt; &amp; Sons");
    expect(m.telegramBody).not.toContain("<Corp>");
  });
});

describe("composeNotificationMessage — income-only daily summary", () => {
  it("shows income-only message when spentMinor=0 and incomeMinor>0", () => {
    const m = composeNotificationMessage("DAILY_SUMMARY", {
      spentMinor: 0,
      incomeMinor: 500000,
      netMinor: 500000,
      transactionCount: 1,
      topCategoryName: null,
      insight: null,
      hasActivity: true,
      currency: "INR",
    });
    expect(m.body).toContain("₹5,000");
    expect(m.body).toContain("No expenses recorded");
    expect(m.body).not.toContain("Spending: ₹0");
  });

  it("income-only telegramBody does not show Spending: ₹0 line", () => {
    const m = composeNotificationMessage("DAILY_SUMMARY", {
      spentMinor: 0,
      incomeMinor: 300000,
      netMinor: 300000,
      transactionCount: 2,
      topCategoryName: null,
      insight: null,
      hasActivity: true,
      currency: "INR",
    });
    const tg = m.telegramBody ?? m.body;
    expect(tg).toContain("No expenses recorded");
    expect(tg).not.toContain("Spending: ₹0");
  });

  it("normal spending still shows Spending line", () => {
    const m = composeNotificationMessage("DAILY_SUMMARY", {
      spentMinor: 150000,
      incomeMinor: 0,
      netMinor: -150000,
      transactionCount: 2,
      topCategoryName: null,
      insight: null,
      hasActivity: true,
      currency: "INR",
    });
    expect(m.body).toContain("Spending: ₹1,500");
    expect(m.body).not.toContain("No expenses recorded");
  });
});

describe("composeNotificationMessage — slackBody", () => {
  it("GOAL_CONTRIBUTION includes slackBody with goal name and amount", () => {
    const m = composeNotificationMessage("GOAL_CONTRIBUTION", {
      goalName: "Emergency Fund",
      contributionMinor: 2000000,
      progressPct: 42,
      currency: "INR",
    });
    expect(m.slackBody).toBeTruthy();
    expect(m.slackBody).toContain("Emergency Fund");
    expect(m.slackBody).toContain("₹20,000");
  });

  it("CC_PAYMENT_TODAY includes slackBody with card and amount", () => {
    const m = composeNotificationMessage("CC_PAYMENT_TODAY", {
      accountName: "HDFC Regalia",
      outstandingMinor: 1500000,
      currency: "INR",
    });
    expect(m.slackBody).toContain("HDFC Regalia");
    expect(m.slackBody).toContain("₹15,000");
  });

  it("WEEKLY_SUMMARY includes slackBody with spent and received", () => {
    const m = composeNotificationMessage("WEEKLY_SUMMARY", {
      spentMinor: 500000,
      incomeMinor: 1000000,
      topCategoryName: null,
      currency: "INR",
    });
    expect(m.slackBody).toContain("₹5,000");
    expect(m.slackBody).toContain("₹10,000");
  });
});

describe("composeNotificationMessage — email subjects", () => {
  it("BUDGET_80 has emailSubject", () => {
    const m = composeNotificationMessage("BUDGET_80", {
      budgetName: "Food",
      spentMinor: 800000,
      limitMinor: 1000000,
      daysLeft: 5,
      currency: "INR",
    });
    expect(m.emailSubject).toBeTruthy();
    expect(m.emailSubject).toContain("Food");
  });

  it("SECURITY_PASSWORD_CHANGED has emailSubject", () => {
    const m = composeNotificationMessage("SECURITY_PASSWORD_CHANGED", {});
    expect(m.emailSubject).toBe("Your Spencare password was changed");
  });

  it("SECURITY_NEW_LOGIN has emailSubject", () => {
    const m = composeNotificationMessage("SECURITY_NEW_LOGIN", { location: "Bengaluru" });
    expect(m.emailSubject).toBe("New sign-in to your Spencare account");
  });

  it("SECURITY_2FA_CHANGED has emailSubject", () => {
    const m = composeNotificationMessage("SECURITY_2FA_CHANGED", {});
    expect(m.emailSubject).toBe("Your two-factor authentication was changed");
  });

  it("TRANSACTION_LARGE has emailSubject with amount", () => {
    const m = composeNotificationMessage("TRANSACTION_LARGE", {
      amountMinor: 5000000,
      merchant: "BigMart",
      currency: "INR",
    });
    expect(m.emailSubject).toContain("₹50,000");
  });
});

describe("composeNotificationMessage — weekly/monthly richer content", () => {
  it("WEEKLY_SUMMARY with netMinor shows net in body and telegramBody", () => {
    const m = composeNotificationMessage("WEEKLY_SUMMARY", {
      spentMinor: 500000,
      incomeMinor: 1000000,
      topCategoryName: null,
      netMinor: 500000,
      transactionCount: 8,
      currency: "INR",
    });
    expect(m.body).toContain("+");
    const tg = m.telegramBody ?? m.body;
    expect(tg).toContain("8");
  });

  it("MONTHLY_SUMMARY income-only shows no-expense message", () => {
    const m = composeNotificationMessage("MONTHLY_SUMMARY", {
      monthName: "October",
      spentMinor: 0,
      incomeMinor: 2000000,
      savingsRatePct: null,
      currency: "INR",
    });
    expect(m.body).toContain("No expenses recorded");
    expect(m.body).not.toContain("₹0 spent");
  });

  it("MONTHLY_SUMMARY with savingsRatePct shows rate in slackBody", () => {
    const m = composeNotificationMessage("MONTHLY_SUMMARY", {
      monthName: "September",
      spentMinor: 300000,
      incomeMinor: 500000,
      savingsRatePct: 40,
      currency: "INR",
    });
    expect(m.slackBody).toContain("40%");
  });
});

// ============================================================
// Telegram escaping regression — Findings 2 & 3
// ============================================================
describe("composeNotificationMessage — Telegram escaping regression", () => {
  it("DAILY_SUMMARY topCategoryName with HTML-special chars is escaped in telegramBody", () => {
    const m = composeNotificationMessage("DAILY_SUMMARY", {
      spentMinor: 200000,
      incomeMinor: 0,
      netMinor: -200000,
      transactionCount: 3,
      topCategoryName: "Food & <Drink>",
      insight: null,
      hasActivity: true,
      currency: "INR",
    });
    const tg = m.telegramBody ?? "";
    expect(tg).toContain("Food &amp; &lt;Drink&gt;");
    expect(tg).not.toContain("<Drink>");
  });

  it("DAILY_SUMMARY insight with HTML-special chars is escaped in telegramBody", () => {
    const m = composeNotificationMessage("DAILY_SUMMARY", {
      spentMinor: 200000,
      incomeMinor: 0,
      netMinor: -200000,
      transactionCount: 3,
      topCategoryName: null,
      insight: 'Spending was <higher> than "usual" & last week',
      hasActivity: true,
      currency: "INR",
    });
    const tg = m.telegramBody ?? "";
    expect(tg).toContain("&lt;higher&gt;");
    expect(tg).toContain("&quot;usual&quot;");
    expect(tg).toContain("&amp; last week");
    expect(tg).not.toContain("<higher>");
  });

  it("SECURITY_NEW_LOGIN location with HTML-special chars is escaped in telegramBody", () => {
    const m = composeNotificationMessage("SECURITY_NEW_LOGIN", {
      location: "<script>Mumbai</script> & nearby",
    });
    const tg = m.telegramBody ?? "";
    expect(tg).toContain("&lt;script&gt;Mumbai&lt;/script&gt;");
    expect(tg).toContain("&amp; nearby");
    expect(tg).not.toContain("<script>");
  });
});

// ============================================================
// WEEKLY_SUMMARY and MONTHLY_SUMMARY Slack income-only — Finding 4
// ============================================================
describe("composeNotificationMessage — slackBody income-only (WEEKLY and MONTHLY)", () => {
  it("WEEKLY_SUMMARY with spentMinor=0 and incomeMinor>0: slackBody shows received income, no 'Spent: ₹0'", () => {
    const m = composeNotificationMessage("WEEKLY_SUMMARY", {
      spentMinor: 0,
      incomeMinor: 2000000,
      topCategoryName: null,
      currency: "INR",
    });
    expect(m.slackBody).toContain("₹20,000");
    expect(m.slackBody).toContain("None recorded");
    expect(m.slackBody).not.toMatch(/\*Spent:\*/);
    expect(m.slackBody).not.toContain("₹0");
  });

  it("WEEKLY_SUMMARY normal spending still shows *Spent:* in slackBody", () => {
    const m = composeNotificationMessage("WEEKLY_SUMMARY", {
      spentMinor: 300000,
      incomeMinor: 500000,
      topCategoryName: null,
      currency: "INR",
    });
    expect(m.slackBody).toContain("*Spent:*");
    expect(m.slackBody).toContain("₹3,000");
    expect(m.slackBody).toContain("₹5,000");
  });

  it("MONTHLY_SUMMARY with spentMinor=0 and incomeMinor>0: slackBody shows received income, no 'Spent: ₹0'", () => {
    const m = composeNotificationMessage("MONTHLY_SUMMARY", {
      monthName: "November",
      spentMinor: 0,
      incomeMinor: 5000000,
      savingsRatePct: null,
      currency: "INR",
    });
    expect(m.slackBody).toContain("₹50,000");
    expect(m.slackBody).toContain("None recorded");
    expect(m.slackBody).not.toMatch(/\*Spent:\*/);
    expect(m.slackBody).not.toContain("₹0");
  });

  it("MONTHLY_SUMMARY normal spending still shows *Spent:* in slackBody", () => {
    const m = composeNotificationMessage("MONTHLY_SUMMARY", {
      monthName: "October",
      spentMinor: 1200000,
      incomeMinor: 3000000,
      savingsRatePct: 60,
      currency: "INR",
    });
    expect(m.slackBody).toContain("*Spent:*");
    expect(m.slackBody).toContain("₹12,000");
    expect(m.slackBody).toContain("₹30,000");
  });
});

/**
 * Sweep: every financial-event type (that is, every event type NOT in
 * NEVER_MASKED_EVENTS) must render through a non-default private
 * template. The default fallback ("Spencare update / Something worth
 * knowing happened in your account.") is a safety net, not an answer.
 * This test fires on every new financial event we add.
 */
describe("composeNotificationMessage — sweep: no financial event falls through to the default private template", () => {
  const ALL_EVENTS: NotificationEventType[] = [
    "BUDGET_50","BUDGET_80","BUDGET_90","BUDGET_100","BUDGET_OVER",
    "BALANCE_LOW","BALANCE_ZERO","BALANCE_NEGATIVE",
    "CREDIT_50","CREDIT_80","CREDIT_90","CREDIT_100",
    "GOAL_CONTRIBUTION","GOAL_25","GOAL_50","GOAL_75","GOAL_90","GOAL_COMPLETED",
    "GOAL_PLAN_UPCOMING","GOAL_PLAN_DUE","GOAL_PLAN_MISSED",
    "BILL_7_DAYS","BILL_3_DAYS","BILL_1_DAY","BILL_DUE_TODAY","BILL_OVERDUE","BILL_AMOUNT_CHANGED",
    "COMMITMENT_7_DAYS","COMMITMENT_3_DAYS","COMMITMENT_1_DAY","COMMITMENT_DUE_TODAY","COMMITMENT_OVERDUE","COMMITMENT_SHORTFALL",
    "COMMITMENT_AUTO_PAID","COMMITMENT_AUTO_PAY_FAILED","COMMITMENT_AUTO_PROTECTED","COMMITMENT_PREPARATION",
    "CC_STATEMENT_7_DAYS","CC_STATEMENT_TODAY",
    "CC_PAYMENT_7_DAYS","CC_PAYMENT_3_DAYS","CC_PAYMENT_1_DAY","CC_PAYMENT_TODAY","CC_PAYMENT_OVERDUE",
    "PLAN_ITEM_7_DAYS","PLAN_ITEM_3_DAYS","PLAN_ITEM_1_DAY","PLAN_ITEM_DUE_TODAY","PLAN_ITEM_OVERDUE",
    "PLAN_BUDGET_80","PLAN_BUDGET_OVER","PLAN_COMPLETED",
    "TRANSACTION_LARGE","TRANSACTION_UNUSUAL",
    "SECURITY_PASSWORD_CHANGED","SECURITY_NEW_LOGIN","SECURITY_2FA_CHANGED",
    "GMAIL_CONNECTED","GMAIL_CONNECTION_ERROR","MCP_CONNECTED","MCP_REVOKED",
    "WEEKLY_SUMMARY","MONTHLY_SUMMARY","DAILY_SUMMARY",
    "VEHICLE_MAINTENANCE_DUE","VEHICLE_MAINTENANCE_OVERDUE",
    "VEHICLE_ODOMETER_DUE","VEHICLE_ODOMETER_OVERDUE",
    "VEHICLE_DOCUMENT_EXPIRING_30","VEHICLE_DOCUMENT_EXPIRING_7","VEHICLE_DOCUMENT_EXPIRING_1","VEHICLE_DOCUMENT_EXPIRED",
    "VEHICLE_FUEL_LOGGED",
  ];

  const DEFAULT_FALLBACK_TITLE = "Spencare update";

  for (const event of ALL_EVENTS) {
    if (!isFinanciallySensitiveEvent(event)) continue;
    it(`${event} has a specific private template, not the default fallback`, () => {
      const m = composeNotificationMessage(event, {}, { privacyMode: true });
      expect(m.title).not.toBe(DEFAULT_FALLBACK_TITLE);
      // No currency symbol or digits in the private body (we don't ship
      // numbers in masked notifications).
      expect(m.body).not.toMatch(/₹|\$/);
      expect(m.body).not.toMatch(/\d/);
    });
  }
});
