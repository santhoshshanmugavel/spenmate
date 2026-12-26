import { describe, expect, it } from "vitest";
import { formatAccountDisplayName } from "./accountDisplayName.js";

describe("formatAccountDisplayName", () => {
  // ── Bank account cases ──────────────────────────────────────────────────────

  it("bank: institution + last4", () => {
    expect(formatAccountDisplayName({ name: "HDFC Savings", institution: "HDFC Bank", last4: "8584" }))
      .toBe("HDFC Bank (•••• 8584)");
  });

  it("bank: institution only, no last4", () => {
    expect(formatAccountDisplayName({ name: "HDFC Savings", institution: "HDFC Bank", last4: null }))
      .toBe("HDFC Bank");
  });

  it("bank: last4 only, no institution", () => {
    expect(formatAccountDisplayName({ name: "HDFC Savings", institution: null, last4: "0854" }))
      .toBe("HDFC Savings (•••• 0854)");
  });

  it("bank: name only, no identity", () => {
    expect(formatAccountDisplayName({ name: "HDFC Savings", institution: null, last4: null }))
      .toBe("HDFC Savings");
  });

  // ── Credit card cases ───────────────────────────────────────────────────────

  it("credit card: institution + last4", () => {
    expect(formatAccountDisplayName({ name: "HDFC Credit Card", institution: "HDFC", last4: "2168" }))
      .toBe("HDFC (•••• 2168)");
  });

  it("credit card: institution only", () => {
    expect(formatAccountDisplayName({ name: "ICICI Credit Card", institution: "ICICI", last4: null }))
      .toBe("ICICI");
  });

  it("credit card: last4 only", () => {
    expect(formatAccountDisplayName({ name: "ICICI Credit Card", institution: null, last4: "9999" }))
      .toBe("ICICI Credit Card (•••• 9999)");
  });

  it("credit card: name only", () => {
    expect(formatAccountDisplayName({ name: "HDFC Credit Card", institution: null, last4: null }))
      .toBe("HDFC Credit Card");
  });

  // ── Edge cases ──────────────────────────────────────────────────────────────

  it("preserves leading zeroes in last4", () => {
    expect(formatAccountDisplayName({ name: "SBI Savings", institution: "SBI", last4: "0001" }))
      .toBe("SBI (•••• 0001)");
  });

  it("preserves leading zero pairs", () => {
    expect(formatAccountDisplayName({ name: "Axis Bank", institution: "Axis Bank", last4: "0100" }))
      .toBe("Axis Bank (•••• 0100)");
  });

  it("legacy account with undefined identity", () => {
    expect(formatAccountDisplayName({ name: "Old Account", institution: undefined, last4: undefined }))
      .toBe("Old Account");
  });

  it("empty string institution falls back to name", () => {
    expect(formatAccountDisplayName({ name: "My Bank", institution: "", last4: "1234" }))
      .toBe("My Bank (•••• 1234)");
  });

  it("whitespace-only institution falls back to name", () => {
    expect(formatAccountDisplayName({ name: "My Bank", institution: "   ", last4: null }))
      .toBe("My Bank");
  });

  it("long institution name", () => {
    const long = "State Bank of India (Central Branch)";
    expect(formatAccountDisplayName({ name: "SBI", institution: long, last4: "1234" }))
      .toBe(`${long} (•••• 1234)`);
  });

  it("name already contains institution text — institution takes precedence, no duplication", () => {
    expect(formatAccountDisplayName({ name: "HDFC Bank", institution: "HDFC Bank", last4: "8584" }))
      .toBe("HDFC Bank (•••• 8584)");
  });

  it("cash account with name only", () => {
    expect(formatAccountDisplayName({ name: "Cash", institution: null, last4: null }))
      .toBe("Cash");
  });

  // ── Disambiguation and boundary cases ───────────────────────────────────────

  it("two accounts sharing institution but different last4 produce distinct strings", () => {
    const a = formatAccountDisplayName({ name: "Account A", institution: "HDFC Bank", last4: "1234" });
    const b = formatAccountDisplayName({ name: "Account B", institution: "HDFC Bank", last4: "5678" });
    expect(a).toBe("HDFC Bank (•••• 1234)");
    expect(b).toBe("HDFC Bank (•••• 5678)");
    expect(a).not.toBe(b);
  });

  it("two accounts sharing institution with no last4 produce identical strings (documents limitation)", () => {
    const a = formatAccountDisplayName({ name: "Savings", institution: "HDFC Bank", last4: null });
    const b = formatAccountDisplayName({ name: "Salary", institution: "HDFC Bank", last4: null });
    expect(a).toBe("HDFC Bank");
    expect(b).toBe("HDFC Bank");
  });

  it("last4 with all leading zeros: 0000", () => {
    expect(formatAccountDisplayName({ name: "Account", institution: "SBI", last4: "0000" }))
      .toBe("SBI (•••• 0000)");
  });

  it("institution name that includes digits is not treated as last4", () => {
    expect(formatAccountDisplayName({ name: "Account", institution: "HDFC 123", last4: null }))
      .toBe("HDFC 123");
  });
});
