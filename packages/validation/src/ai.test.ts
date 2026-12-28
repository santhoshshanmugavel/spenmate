import { describe, expect, it } from "vitest";
import {
  proposeAddExpenseSchema,
  proposeGoalContributionSchema,
  confirmCommandSchema,
  cancelCommandSchema,
  sendMessageSchema,
  searchTransactionsToolSchema,
  proposeCreateAccountSchema,
} from "./ai.js";
import { createExpenseSchema } from "./transactions.js";

describe("AI tool schemas reuse existing command schemas (ai-architecture.md §4)", () => {
  it("proposeAddExpenseSchema is literally the same schema object as createExpenseSchema", () => {
    expect(proposeAddExpenseSchema).toBe(createExpenseSchema);
  });

  it("rejects the exact same invalid input createExpenseSchema would reject", () => {
    const result = proposeAddExpenseSchema.safeParse({ kind: "expense", accountId: "not-a-uuid", amountMinor: -5 });
    expect(result.success).toBe(false);
  });

  it("accepts a valid goal contribution proposal", () => {
    const result = proposeGoalContributionSchema.safeParse({
      goalId: "289f5e56-21a8-4ee0-865f-c02c11f4d874",
      accountId: "8cad1f12-3b01-4a55-9aa9-3ce1fef58491",
      amountMinor: 50000,
    });
    expect(result.success).toBe(true);
  });
});

describe("confirmCommandSchema / cancelCommandSchema", () => {
  it("requires a valid confirmationId", () => {
    expect(confirmCommandSchema.safeParse({ confirmationId: "not-a-uuid" }).success).toBe(false);
    expect(confirmCommandSchema.safeParse({ confirmationId: "289f5e56-21a8-4ee0-865f-c02c11f4d874" }).success).toBe(true);
    expect(cancelCommandSchema.safeParse({ confirmationId: "289f5e56-21a8-4ee0-865f-c02c11f4d874" }).success).toBe(true);
  });
});

describe("sendMessageSchema", () => {
  it("rejects an empty message", () => {
    expect(sendMessageSchema.safeParse({ conversationId: null, content: "" }).success).toBe(false);
  });

  it("rejects an oversized message (bounded message size, §14)", () => {
    expect(sendMessageSchema.safeParse({ conversationId: null, content: "a".repeat(8001) }).success).toBe(false);
  });

  it("accepts a new conversation (null id) or an existing one", () => {
    expect(sendMessageSchema.safeParse({ conversationId: null, content: "How much can I spend?" }).success).toBe(true);
    expect(sendMessageSchema.safeParse({ conversationId: "289f5e56-21a8-4ee0-865f-c02c11f4d874", content: "hi" }).success).toBe(true);
  });
});

describe("searchTransactionsToolSchema", () => {
  it("defaults limit and caps it at 50", () => {
    const parsed = searchTransactionsToolSchema.parse({});
    expect(parsed.limit).toBe(10);
    expect(searchTransactionsToolSchema.safeParse({ limit: 51 }).success).toBe(false);
  });
});

// Regression coverage for the MCP createAccount identity bypass fix:
// bank/credit_card must carry institution + last4; cash/investment/epfo must not.
describe("proposeCreateAccountSchema", () => {
  const base = { name: "My Account", currency: "INR" };

  it("accepts a valid bank account with institution and last4", () => {
    const result = proposeCreateAccountSchema.safeParse({
      ...base,
      type: "bank",
      balanceMinor: 500000,
      institution: "HDFC Bank",
      last4: "4242",
    });
    expect(result.success).toBe(true);
  });

  it("accepts a valid credit_card account with institution, last4, and cardNetwork", () => {
    const result = proposeCreateAccountSchema.safeParse({
      ...base,
      type: "credit_card",
      creditLimitMinor: 100000,
      creditUsedMinor: 25000,
      institution: "ICICI Bank",
      last4: "7777",
      cardNetwork: "visa",
    });
    expect(result.success).toBe(true);
  });

  it("rejects a bank account missing institution", () => {
    const result = proposeCreateAccountSchema.safeParse({ ...base, type: "bank", last4: "4242" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((i) => i.path.includes("institution"))).toBe(true);
    }
  });

  it("rejects a bank account missing last4", () => {
    const result = proposeCreateAccountSchema.safeParse({ ...base, type: "bank", institution: "HDFC Bank" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((i) => i.path.includes("last4"))).toBe(true);
    }
  });

  it("rejects an empty institution for a credit_card account", () => {
    const result = proposeCreateAccountSchema.safeParse({ ...base, type: "credit_card", institution: "", last4: "1234" });
    expect(result.success).toBe(false);
  });

  it("rejects a whitespace-only institution", () => {
    const result = proposeCreateAccountSchema.safeParse({ ...base, type: "bank", institution: "   ", last4: "1234" });
    expect(result.success).toBe(false);
  });

  it.each([
    ["123", "3 digits (too short)"],
    ["12345", "5 digits (too long)"],
    ["12a4", "contains a letter"],
    [" 1234", "leading whitespace"],
    ["1234 ", "trailing whitespace"],
    ["１２３４", "Unicode full-width digit lookalikes"],
  ])("rejects last4 = %j (%s)", (last4) => {
    const result = proposeCreateAccountSchema.safeParse({ ...base, type: "bank", institution: "HDFC Bank", last4 });
    expect(result.success).toBe(false);
  });

  it.each(["cash", "investment", "epfo"] as const)("accepts a %s account with no institution/last4", (type) => {
    const extra = type === "investment" ? { marketValueMinor: 100000 } : { balanceMinor: 100000 };
    const result = proposeCreateAccountSchema.safeParse({ ...base, type, ...extra });
    expect(result.success).toBe(true);
  });

  it.each(["cash", "investment", "epfo"] as const)("rejects a %s account when institution is supplied", (type) => {
    const extra = type === "investment" ? { marketValueMinor: 100000 } : { balanceMinor: 100000 };
    const result = proposeCreateAccountSchema.safeParse({ ...base, type, ...extra, institution: "HDFC Bank" });
    expect(result.success).toBe(false);
  });

  it("rejects a cash account when last4 is supplied", () => {
    const result = proposeCreateAccountSchema.safeParse({ ...base, type: "cash", balanceMinor: 100000, last4: "1234" });
    expect(result.success).toBe(false);
  });

  it("rejects an investment account when both institution and last4 are supplied", () => {
    const result = proposeCreateAccountSchema.safeParse({
      ...base,
      type: "investment",
      marketValueMinor: 100000,
      institution: "Zerodha",
      last4: "1234",
    });
    expect(result.success).toBe(false);
  });
});
