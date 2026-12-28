import { describe, expect, it } from "vitest";
import type { AccountRow } from "@spencare/domain-infra";
import { toAiAccountSummaryInput, toAiAccountSummariesForContext } from "./aiAccountSummary.js";

function accountRow(overrides: Partial<AccountRow> = {}): AccountRow {
  return {
    id: "a1",
    user_id: "u1",
    type: "bank",
    name: "HDFC Bank",
    currency: "INR",
    balance_minor: 1000000,
    credit_limit_minor: null,
    credit_used_minor: null,
    market_value_minor: null,
    is_archived: false,
    created_at: "",
    updated_at: "",
    statement_close_day: null,
    payment_due_day: null,
    institution: null,
    last4: null,
  card_network: null,
    ...overrides,
  };
}

describe("toAiAccountSummaryInput — shared account mapping (Phase 18 relocation)", () => {
  it("maps a bank/cash account as spendable, using balance_minor", () => {
    const result = toAiAccountSummaryInput(accountRow({ type: "bank", balance_minor: 500000 }));
    expect(result).toEqual({ id: "a1", name: "HDFC Bank", type: "bank", currency: "INR", spendable: true, balanceMinor: 500000 });
  });

  it("maps a credit_card account from the shared accounting projection -- never balance_minor or the signed legacy field", () => {
    const result = toAiAccountSummaryInput(
      accountRow({
        type: "credit_card",
        name: "HDFC Credit Card",
        balance_minor: 0,
        credit_limit_minor: 10000000,
        credit_used_minor: -999999,
        card_debt_minor: 3000000,
        issuer_credit_balance_minor: 0,
        cash_advance_pool_minor: 0,
        available_credit_minor: 7000000,
        utilization_percent: 30,
      }),
    );
    expect(result).toEqual({
      id: "a1",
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
    });
    expect(result).not.toHaveProperty("balanceMinor");
  });

  it("maps an investment account as non-spendable, using market_value_minor", () => {
    const result = toAiAccountSummaryInput(accountRow({ type: "investment", name: "Zerodha", market_value_minor: 5000000 }));
    expect(result).toEqual({ id: "a1", name: "Zerodha", type: "investment", currency: "INR", spendable: false, marketValueMinor: 5000000 });
  });

  it("requires the canonical accounting projection for a credit card", () => {
    expect(() => toAiAccountSummaryInput(accountRow({ type: "credit_card" }))).toThrow(/projection missing/);
    const result = toAiAccountSummaryInput(accountRow({
      type: "credit_card",
      credit_limit_minor: null,
      credit_used_minor: null,
      card_debt_minor: 0,
      issuer_credit_balance_minor: 0,
      cash_advance_pool_minor: 0,
      available_credit_minor: 0,
      utilization_percent: 0,
    }));
    expect(result).toMatchObject({ creditLimitMinor: 0, cardDebtMinor: 0, utilizationPercent: 0 });
  });

  it("EPFO AI safety (Phase 3 Part 2): returns null rather than a fabricated ₹0", () => {
    // Spensa must never say "your EPFO is ₹0" when the real EPFO balance
    // may be lakhs. Until the Phase 11 integration wires a real async
    // ledger lookup, this mapper returns null for EPFO so EPFO is
    // simply absent from the AI context -- a safer failure mode than
    // a wrong number.
    const result = toAiAccountSummaryInput(accountRow({ type: "epfo", name: "EPFO" }));
    expect(result).toBeNull();
  });
});

describe("toAiAccountSummariesForContext — filters out EPFO nulls", () => {
  it("maps a mixed list, dropping EPFO entries, keeping bank/credit/investment", () => {
    const accounts = [
      accountRow({ id: "b1", type: "bank", name: "HDFC", balance_minor: 500000 }),
      accountRow({ id: "e1", type: "epfo", name: "EPFO" }),
      accountRow({
        id: "c1", type: "credit_card", name: "AmEx", credit_limit_minor: 100000, credit_used_minor: 20000,
        card_debt_minor: 20000, issuer_credit_balance_minor: 0, cash_advance_pool_minor: 0,
        available_credit_minor: 80000, utilization_percent: 20,
      }),
      accountRow({ id: "i1", type: "investment", name: "Zerodha", market_value_minor: 300000 }),
      accountRow({ id: "e2", type: "epfo", name: "EPFO second" }),
    ];
    const result = toAiAccountSummariesForContext(accounts);
    expect(result).toHaveLength(3);
    expect(result.map((a) => a.id)).toEqual(["b1", "c1", "i1"]);
    // No EPFO row should ever appear in this list.
    expect(result.find((a) => a.type === "epfo")).toBeUndefined();
  });

  it("empty input returns empty output", () => {
    expect(toAiAccountSummariesForContext([])).toEqual([]);
  });
});

// ── Prompt 9 (Financial Identity Privacy): the AI-bound `name` must never
// carry the last4 suffix `formatAccountDisplayName` adds for in-app display.
// These tests previously asserted the suffix WAS present -- that was the
// leak this mapper fed into `AiContext`/MCP's `getAccounts`, corrected here.
describe("toAiAccountSummaryInput — AI-safe identity (never last4)", () => {
  it("bank/cash account name omits the last4 suffix even when set", () => {
    const result = toAiAccountSummaryInput(accountRow({ type: "bank", name: "HDFC Savings", institution: "HDFC Bank", last4: "5678" }));
    expect(result?.name).toBe("HDFC Savings");
  });

  it("bank/cash account name is returned as-is when last4 is null", () => {
    const result = toAiAccountSummaryInput(accountRow({ type: "bank", name: "HDFC Savings", last4: null }));
    expect(result?.name).toBe("HDFC Savings");
  });

  it("credit card name omits the last4 suffix even when set", () => {
    const result = toAiAccountSummaryInput(accountRow({
      type: "credit_card", name: "ICICI Coral", institution: "ICICI Bank", last4: "1234",
  card_network: null,
      credit_limit_minor: 5000000, credit_used_minor: 1000000,
      card_debt_minor: 1000000, issuer_credit_balance_minor: 0, cash_advance_pool_minor: 0,
      available_credit_minor: 4000000, utilization_percent: 20,
    }));
    expect(result?.name).toBe("ICICI Coral");
  });

  it("two credit cards from the same institution and name are no longer disambiguated by name — id is the only distinguishing AI-safe field", () => {
    const card1 = toAiAccountSummaryInput(accountRow({
      id: "c1", type: "credit_card", name: "HDFC Regalia", institution: "HDFC Bank", last4: "1111",
  card_network: null,
      card_debt_minor: 0, issuer_credit_balance_minor: 0, cash_advance_pool_minor: 0,
      available_credit_minor: 1000000, utilization_percent: 0,
    }));
    const card2 = toAiAccountSummaryInput(accountRow({
      id: "c2", type: "credit_card", name: "HDFC Regalia", institution: "HDFC Bank", last4: "2222",
  card_network: null,
      card_debt_minor: 0, issuer_credit_balance_minor: 0, cash_advance_pool_minor: 0,
      available_credit_minor: 1000000, utilization_percent: 0,
    }));
    expect(card1?.name).toBe("HDFC Regalia");
    expect(card2?.name).toBe("HDFC Regalia");
    expect(card1?.name).toBe(card2?.name);
    expect(card1?.id).not.toBe(card2?.id);
  });

  it("investment account name omits the last4 suffix even when set", () => {
    const result = toAiAccountSummaryInput(accountRow({ type: "investment", name: "Zerodha Demat", institution: null, last4: "0099",
  card_network: null, market_value_minor: 5000000 }));
    expect(result?.name).toBe("Zerodha Demat");
  });

  it("never leaks last4 even with a leading-zero suffix", () => {
    const result = toAiAccountSummaryInput(accountRow({ type: "bank", name: "SBI Savings", institution: null, last4: "0012" }));
    expect(result?.name).toBe("SBI Savings");
    expect(result?.name).not.toContain("0012");
  });

  it("account id is never altered by the AI-safe name projection", () => {
    const result = toAiAccountSummaryInput(accountRow({ id: "stable-uuid", name: "HDFC Savings", last4: "5678" }));
    expect(result?.id).toBe("stable-uuid");
  });
});
