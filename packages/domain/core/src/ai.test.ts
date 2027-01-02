import { describe, expect, it } from "vitest";
import {
  redactFinancialSnapshot,
  redactBudgetSummaries,
  redactGoalSummaries,
  redactBillSummaries,
  redactCashFlowSummary,
  describeAmountForProvider,
  redactFinancialText,
  isGroupedNumberString,
  calculateCreditUtilization,
  type AiAccountSummaryInput,
} from "./ai.js";

function bankAccount(overrides: Partial<Extract<AiAccountSummaryInput, { type: "bank" | "cash" }>> = {}): AiAccountSummaryInput {
  return { id: "a1", name: "HDFC", type: "bank", currency: "INR", spendable: true, balanceMinor: 1000000, ...overrides };
}

function creditCardAccount(overrides: Partial<Extract<AiAccountSummaryInput, { type: "credit_card" }>> = {}): AiAccountSummaryInput {
  return {
    id: "c1",
    name: "HDFC Credit Card",
    type: "credit_card",
    currency: "INR",
    spendable: false,
    creditLimitMinor: 10000000,
    cardDebtMinor: 3000000,
    issuerCreditBalanceMinor: 0,
    cashAdvancePoolMinor: 0,
    availableCreditMinor: 7000000,
    utilizationPercent: 30,
    ...overrides,
  };
}

describe("redactFinancialSnapshot — Privacy Mode OFF", () => {
  it("passes real amounts through unchanged for a bank account", () => {
    const result = redactFinancialSnapshot(
      { safeToSpend: { state: "balance_only", amountMinor: 500000, currency: "INR" }, accounts: [bankAccount()] },
      false,
    );
    expect(result.safeToSpend.amount).toEqual({ amountMinor: 500000, currency: "INR" });
    const account = result.accounts[0]!;
    expect(account.spendable).toBe(true);
    if (account.spendable) expect(account.balance).toEqual({ amountMinor: 1000000, currency: "INR" });
  });
});

describe("redactFinancialSnapshot — Phase 28: owned vs. credit-available composition", () => {
  it("includes and redacts the composition breakdown when the caller provides it", () => {
    const result = redactFinancialSnapshot(
      {
        safeToSpend: { state: "budget_and_goals", amountMinor: 9500000, currency: "INR", ownedSpendableMinor: 5500000, creditAvailableMinor: 4000000 },
        accounts: [],
      },
      false,
    );
    expect(result.safeToSpend.ownedSpendable).toEqual({ amountMinor: 5500000, currency: "INR" });
    expect(result.safeToSpend.creditAvailable).toEqual({ amountMinor: 4000000, currency: "INR" });
  });

  it("masks the composition breakdown too under Privacy Mode -- never a side channel around masking", () => {
    const result = redactFinancialSnapshot(
      {
        safeToSpend: { state: "budget_and_goals", amountMinor: 9500000, currency: "INR", ownedSpendableMinor: 5500000, creditAvailableMinor: 4000000 },
        accounts: [],
      },
      true,
    );
    expect(result.safeToSpend.ownedSpendable).toEqual({ private: true });
    expect(result.safeToSpend.creditAvailable).toEqual({ private: true });
  });

  it("omits the breakdown entirely for a pre-Phase-28 caller that doesn't supply it -- backward compatible", () => {
    const result = redactFinancialSnapshot({ safeToSpend: { state: "balance_only", amountMinor: 500000, currency: "INR" }, accounts: [] }, false);
    expect(result.safeToSpend.ownedSpendable).toBeUndefined();
    expect(result.safeToSpend.creditAvailable).toBeUndefined();
  });
});

describe("redactFinancialSnapshot — Privacy Mode ON", () => {
  it("never includes the real amountMinor anywhere in the output", () => {
    const result = redactFinancialSnapshot(
      { safeToSpend: { state: "balance_only", amountMinor: 500000, currency: "INR" }, accounts: [bankAccount()] },
      true,
    );
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("500000");
    expect(serialized).not.toContain("1000000");
    expect(result.safeToSpend.amount).toEqual({ private: true });
    const account = result.accounts[0]!;
    if (account.spendable) expect(account.balance).toEqual({ private: true });
  });

  it("still exposes non-monetary fields (state, name, type) -- masking hides amounts, not activity", () => {
    const result = redactFinancialSnapshot(
      { safeToSpend: { state: "budget_and_goals", amountMinor: 100, currency: "INR" }, accounts: [] },
      true,
    );
    expect(result.safeToSpend.state).toBe("budget_and_goals");
  });
});

describe("redactFinancialSnapshot — credit_card accounts (Spensa Spec v1.0 correction, Conflict-1)", () => {
  it("represents a credit card via creditLimit/creditUsed/availableCredit/creditUtilization, never a plain balance", () => {
    const result = redactFinancialSnapshot(
      { safeToSpend: { state: "balance_only", amountMinor: 0, currency: "INR" }, accounts: [creditCardAccount()] },
      false,
    );
    const account = result.accounts[0]!;
    expect(account.type).toBe("credit_card");
    expect(account.spendable).toBe(false);
    if (account.type === "credit_card") {
      expect(account.creditLimit).toEqual({ amountMinor: 10000000, currency: "INR" });
      expect(account.creditUsed).toEqual({ amountMinor: 3000000, currency: "INR" });
      expect(account.availableCredit).toEqual({ amountMinor: 7000000, currency: "INR" });
      expect(account.creditUtilization).toBe(0.3);
    }
    expect("balance" in account).toBe(false);
  });

  it("is marked spendable: false -- structurally distinct from cash, never eligible to be summed into Safe-to-Spend by a careless caller", () => {
    const result = redactFinancialSnapshot({ safeToSpend: { state: "balance_only", amountMinor: 0, currency: "INR" }, accounts: [creditCardAccount()] }, false);
    expect(result.accounts[0]!.spendable).toBe(false);
  });

  it("redacts every credit monetary figure, including utilization, when Privacy Mode is on", () => {
    const result = redactFinancialSnapshot({ safeToSpend: { state: "balance_only", amountMinor: 0, currency: "INR" }, accounts: [creditCardAccount()] }, true);
    const account = result.accounts[0]!;
    if (account.type === "credit_card") {
      expect(account.creditLimit).toEqual({ private: true });
      expect(account.creditUsed).toEqual({ private: true });
      expect(account.availableCredit).toEqual({ private: true });
      expect(account.creditUtilization).toEqual({ private: true });
    }
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("10000000");
    expect(serialized).not.toContain("3000000");
    expect(serialized).not.toContain("7000000");
    expect(serialized).not.toContain("0.3");
  });

  it("represents an investment account as non-spendable market value, never counted as cash", () => {
    const result = redactFinancialSnapshot(
      {
        safeToSpend: { state: "balance_only", amountMinor: 0, currency: "INR" },
        accounts: [{ id: "i1", name: "Zerodha", type: "investment", currency: "INR", spendable: false, marketValueMinor: 5000000 }],
      },
      false,
    );
    const account = result.accounts[0]!;
    expect(account.type).toBe("investment");
    expect(account.spendable).toBe(false);
    if (account.type === "investment") expect(account.marketValue).toEqual({ amountMinor: 5000000, currency: "INR" });
  });
});

describe("calculateCreditUtilization", () => {
  it("computes used / limit", () => {
    expect(calculateCreditUtilization(300000, 1000000)).toBe(0.3);
  });

  it("returns null (never Infinity/NaN) when limit is 0 -- 'unknown', not '0% used'", () => {
    expect(calculateCreditUtilization(0, 0)).toBeNull();
    expect(calculateCreditUtilization(500, 0)).toBeNull();
  });

  it("returns null for a negative limit (defensive -- should never occur given the DB's own check constraint)", () => {
    expect(calculateCreditUtilization(500, -100)).toBeNull();
  });
});

describe("redactBudgetSummaries / redactGoalSummaries / redactBillSummaries / redactCashFlowSummary", () => {
  it("redacts every monetary field when Privacy Mode is on", () => {
    const budgets = redactBudgetSummaries([{ id: "b1", categoryName: "Dining", limitMinor: 600000, spentMinor: 470000, currency: "INR" }], true);
    expect(JSON.stringify(budgets)).not.toMatch(/600000|470000/);
    expect(budgets[0]!.limit).toEqual({ private: true });

    const goals = redactGoalSummaries([{ id: "g1", name: "Emergency Fund", targetAmountMinor: 1000000, savedAmountMinor: 250000, currency: "INR" }], true);
    expect(JSON.stringify(goals)).not.toMatch(/1000000|250000/);

    const bills = redactBillSummaries([{ id: "p1", merchant: "Netflix", expectedAmountMinor: 49900, currency: "INR", expectedDate: "2026-09-15" }], true);
    expect(JSON.stringify(bills)).not.toMatch(/49900/);
    expect(bills[0]!.merchant).toBe("Netflix"); // non-monetary, never masked

    const cashFlow = redactCashFlowSummary({ incomeMinor: 5000000, expenseMinor: 4397200, netMinor: 602800, currency: "INR" }, true);
    expect(JSON.stringify(cashFlow)).not.toMatch(/5000000|4397200|602800/);
  });

  it("a null expected bill amount stays null, not falsely redacted as an amount", () => {
    const bills = redactBillSummaries([{ id: "p1", merchant: "Varies", expectedAmountMinor: null, currency: "INR", expectedDate: "2026-09-15" }], true);
    expect(bills[0]!.expectedAmount).toBeNull();
  });

  it("passes real figures through unchanged when Privacy Mode is off", () => {
    const budgets = redactBudgetSummaries([{ id: "b1", categoryName: "Dining", limitMinor: 600000, spentMinor: 470000, currency: "INR" }], false);
    expect(budgets[0]!.limit).toEqual({ amountMinor: 600000, currency: "INR" });
  });
});

describe("describeAmountForProvider", () => {
  it("returns a real formatted amount when Privacy Mode is off", () => {
    expect(describeAmountForProvider(50000, "INR", false)).toBe("INR 500");
  });

  it("never includes the real number when Privacy Mode is on", () => {
    const result = describeAmountForProvider(50000, "INR", true);
    expect(result).not.toMatch(/500|50000/);
    expect(result).toContain("private");
  });
});

describe("redactFinancialText -- Phase 27 defense-in-depth redaction of Spensa's own free-form output", () => {
  it("passes text through completely unchanged when Privacy Mode is off", () => {
    const text = "You spent ₹10,000 on Dining this month, which is 78% of your ₹12,800 budget.";
    expect(redactFinancialText(text, false)).toBe(text);
  });

  it("redacts a plain ₹ amount with comma grouping", () => {
    expect(redactFinancialText("You spent ₹10,000 on Dining.", true)).toBe("You spent ₹* on Dining.");
  });

  it("redacts a ₹ amount with a decimal portion", () => {
    expect(redactFinancialText("Safe to Spend is ₹7,250.00 right now.", true)).toBe("Safe to Spend is ₹* right now.");
  });

  it("redacts every occurrence in a sentence with multiple amounts", () => {
    expect(redactFinancialText("Budget: ₹10,000, spent: ₹4,500, remaining: ₹5,500.", true)).toBe(
      "Budget: ₹*, spent: ₹*, remaining: ₹*.",
    );
  });

  it("redacts an amount with no comma grouping (small figure)", () => {
    expect(redactFinancialText("Your coffee cost ₹150 today.", true)).toBe("Your coffee cost ₹* today.");
  });

  it("redacts a negative amount, sign included", () => {
    expect(redactFinancialText("You're -₹500 over budget this month.", true)).toBe("You're ₹* over budget this month.");
  });

  it("redacts 'Rs.' and 'Rs' prefixed amounts, preserving the marker used", () => {
    expect(redactFinancialText("That's about Rs. 2,500.", true)).toBe("That's about Rs.*.");
    expect(redactFinancialText("That's about Rs 2,500.", true)).toBe("That's about Rs*.");
  });

  it("redacts 'INR' prefixed amounts case-insensitively", () => {
    expect(redactFinancialText("The total is INR 45,000.", true)).toBe("The total is INR*.");
    expect(redactFinancialText("The total is inr 45,000.", true)).toBe("The total is inr*.");
  });

  it("never redacts a bare year with no currency marker", () => {
    expect(redactFinancialText("Your goal target date is in 2026.", true)).toBe("Your goal target date is in 2026.");
  });

  it("never redacts a percentage with no currency marker", () => {
    expect(redactFinancialText("You've used 78% of your Dining budget.", true)).toBe("You've used 78% of your Dining budget.");
  });

  it("never redacts a plain date with no currency marker", () => {
    expect(redactFinancialText("Your bill is due on 30/08/2026.", true)).toBe("Your bill is due on 30/08/2026.");
  });

  it("never redacts a bare number with no currency marker, even in an obviously financial sentence", () => {
    // Deliberate scope boundary (see redactFinancialText's own doc
    // comment): a bare number cannot be reliably distinguished from a
    // year/ID/percentage/date without a marker, so it is left untouched
    // rather than risk over-redacting non-financial numbers.
    expect(redactFinancialText("I saved 10000 for my trip this year.", true)).toBe("I saved 10000 for my trip this year.");
  });

  it("never redacts an unrelated ID-shaped or count-shaped number", () => {
    expect(redactFinancialText("You have 3 upcoming bills and 12 transactions this month.", true)).toBe(
      "You have 3 upcoming bills and 12 transactions this month.",
    );
  });

  it("handles an amount at the very start and end of the text", () => {
    expect(redactFinancialText("₹1,000 is what you spent, total ₹2,000", true)).toBe("₹* is what you spent, total ₹*");
  });

  it("redacts an amount using Indian lakh-style comma grouping (2-digit groups)", () => {
    expect(redactFinancialText("Your balance is ₹1,00,000 today.", true)).toBe("Your balance is ₹* today.");
  });

  it("leaves non-currency text completely untouched when there is nothing to redact", () => {
    const text = "You're on track with your Emergency Fund goal. Keep it up!";
    expect(redactFinancialText(text, true)).toBe(text);
  });
});

describe("redactFinancialText -- SEC-14 R1 residual closure (markers, grouping, postfix)", () => {
  const NBSP = " ";
  const THIN = " ";
  const NNBSP = " ";

  it.each([
    ["$73,421", "$*"],
    ["Paid $73,421 for rent", "Paid $* for rent"],
    ["£12,345.67 left", "£* left"],
    ["€1.234.567,89 total", "€* total"],
    ["¥73,421", "¥*"],
    ["USD 73,421", "USD*"],
    ["usd 5,000", "usd*"],
    ["EUR12,345", "EUR*"],
    ["KD 12.345 balance", "KD* balance"],
    ["₹1 00 000 left", "₹* left"],
    ["₹73 421 left", "₹* left"],
    ["Rs 12 34 567 left", "Rs* left"],
    [`₹1${NBSP}00${NBSP}000 left`, "₹* left"],
    [`₹73${THIN}421 left`, "₹* left"],
    [`₹73${NNBSP}421 left`, "₹* left"],
    ["₹5'000 left", "₹* left"],
    ["₹1,00,000.50 left", "₹* left"],
  ])("redacts prefix-marked figure %j", (input, expected) => {
    expect(redactFinancialText(input, true)).toBe(expected);
  });

  it.each([
    ["73,421 USD", "* USD"],
    ["Spent 73,421 USD today", "Spent * USD today"],
    ["1 00 000 INR", "* INR"],
    ["73,421 rupees", "* rupees"],
    ["73,421 Rupees left", "* Rupees left"],
    ["5,000 dollars", "* dollars"],
    ["12 euros", "* euros"],
    ["500 yen", "* yen"],
    ["3 dinars", "* dinars"],
    ["1.234,56 €", "* €"],
    ["12 345,67 EUR", "* EUR"],
    ["1,00,000.50 Rs.", "* Rs."],
    [`12${NBSP}345 USD`, "* USD"],
  ])("redacts postfix-marked figure %j", (input, expected) => {
    expect(redactFinancialText(input, true)).toBe(expected);
  });

  it("never leaves a digit of a grouped figure behind", () => {
    const inputs = ["₹1 00 000", "$12,34,56,789.99", "73 421 USD", "1.234.567,89 EUR", "₹12,345,678,900", "USD 1 234 567.5"];
    for (const input of inputs) {
      expect(redactFinancialText(input, true), input).not.toMatch(/\d/);
    }
  });

  it("keeps a non-financial figure that merely follows a redacted amount", () => {
    expect(redactFinancialText("₹500 3 times", true)).toBe("₹* 3 times");
    expect(redactFinancialText("₹500 12 transactions", true)).toBe("₹* 12 transactions");
    expect(redactFinancialText("₹500 on 12 Dec", true)).toBe("₹* on 12 Dec");
  });

  it("does not treat a currency word or code without an adjacent figure as financial data", () => {
    const text = "USD is a currency. The euro and the rupee are currencies; INR, EUR and yen too. Convert dollars later.";
    expect(redactFinancialText(text, true)).toBe(text);
  });

  it("does not redact non-currency numerals, dates, ids, percentages or weights", () => {
    const text = "Order 73,421 shipped on 2026-12-19 at 12:30; 78% done; ticket 12 345; 5 pounds of rice; v1.2.3; PNR ABC 123.";
    expect(redactFinancialText(text, true)).toBe(text);
  });

  it("never corrupts UUID-shaped confirmation or record IDs", () => {
    // 'BD' in the currency prefix marker (Bahraini Dinar, case-insensitive)
    // would otherwise corrupt hex UUID segments like -bd86- into -bd*-.
    const id = "ce3ad1d0-fdf8-485e-bd86-8ec3499bf109";
    expect(redactFinancialText(id, true)).toBe(id);
    // Approval links embed two UUIDs; both must survive.
    const link = `/settings/mcp/approve?confirmation=${id}&session=4bb43d2e-1234-4bb4-bd6f-aabbccddeeff`;
    expect(redactFinancialText(link, true)).toBe(link);
    // UUIDs in prose alongside real currency must leave the UUID intact.
    expect(redactFinancialText(`Transaction ${id} was ₹500.`, true)).toBe(`Transaction ${id} was ₹*.`);
  });

  it("is a no-op when Privacy Mode is OFF", () => {
    const text = "Paid $73,421 and 73,421 USD and ₹1,00,000";
    expect(redactFinancialText(text, false)).toBe(text);
  });

  it("handles a long digit run without pathological backtracking", () => {
    const started = Date.now();
    const out = redactFinancialText("9".repeat(20000) + " and " + "1,".repeat(5000), true);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(out.length).toBeGreaterThan(0);
  });

  it.each([
    ["73,421  USD", "*  USD"],
    ["73,421   USD", "*   USD"],
    ["₹  500 left", "₹* left"],
    ["₹  73,421", "₹*"],
  ])("redacts %j across a bounded whitespace run between figure and marker", (input, expected) => {
    expect(redactFinancialText(input, true)).toBe(expected);
  });

  it("masks strictly more than the previous grammar on malformed leftovers (superset, never less)", () => {
    // Pinned divergence reported in review: the old pass left digit tails ("₹*5",
    // "₹*.567") or a second marker ("₹* 500 INR") behind; the new one consumes
    // the whole figure. Masking more is the safe direction.
    expect(redactFinancialText("₹1,2345", true)).toBe("₹*");
    expect(redactFinancialText("₹1.234.567", true)).toBe("₹*");
    expect(redactFinancialText("₹1,000 500 INR", true)).toBe("₹* INR");
  });

  it("scans a long run of space-grouped digits linearly (group cap)", () => {
    const started = Date.now();
    const out = redactFinancialText("12 345 ".repeat(20000) + "zzz", true);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(out.endsWith("zzz")).toBe(true);
  });

  it("is idempotent", () => {
    const once = redactFinancialText("Paid $73,421, 73,421 USD, ₹1 00 000 and 12 345,67 EUR.", true);
    expect(redactFinancialText(once, true)).toBe(once);
  });
});

describe("isGroupedNumberString -- whole-string grouped numerals for unclassified structured leaves", () => {
  it.each([
    "73,421", "1,00,000.50", "1,234.56", "12,345", "1,234,567", "12,34,567", "73 421", "1 234.56", "12 345,67", "1 00 000",
    "73'421", "73 421", "73 421", "73 421", "1.234.567,89", "(1,234.56)", "-73,421", " 73,421 ",
  ])("recognises %j as a grouped number", (value) => {
    expect(isGroupedNumberString(value)).toBe(true);
  });

  it("treats a mixed-separator code-like value as grouped (documented over-redaction, safe direction)", () => {
    expect(isGroupedNumberString("123,456 789")).toBe(true);
  });

  it.each([
    "73421", "3.14", "0.82", "1,2", "1,23", "12 34", "2026-12-19", "12:30", "v1.2.3", "ABC 123", "1,234 apples", "hello",
    "", "73,421 USD", "$73,421", "9f1c2d3e-0000-4000-8000-000000000001", "98765 43210", "1.234", "192.168.1.1",
  ])("does not treat %j as a grouped number", (value) => {
    expect(isGroupedNumberString(value)).toBe(false);
  });
});
