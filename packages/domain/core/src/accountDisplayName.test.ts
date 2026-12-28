import { describe, expect, it } from "vitest";
import {
  formatAccountDisplayName,
  formatAccountDisplayNameAriaLabel,
  formatAccountNameForAi,
  type AccountDisplayInput,
} from "./accountDisplayName.js";

describe("formatAccountDisplayName", () => {
  // ── Bank account cases ──────────────────────────────────────────────────────

  it("bank: name + last4 → name is prefix, not institution", () => {
    expect(formatAccountDisplayName({ name: "HDFC Savings Account", institution: "HDFC Bank", last4: "8584" }))
      .toBe("HDFC Savings Account (•••• 8584)");
  });

  it("bank: name + institution, no last4 → name shown alone", () => {
    expect(formatAccountDisplayName({ name: "HDFC Savings Account", institution: "HDFC Bank", last4: null }))
      .toBe("HDFC Savings Account");
  });

  it("bank: name + last4, no institution → name + suffix", () => {
    expect(formatAccountDisplayName({ name: "HDFC Savings Account", institution: null, last4: "0854" }))
      .toBe("HDFC Savings Account (•••• 0854)");
  });

  it("bank: name only, no identity → name shown alone", () => {
    expect(formatAccountDisplayName({ name: "HDFC Savings Account", institution: null, last4: null }))
      .toBe("HDFC Savings Account");
  });

  // ── Credit card cases ───────────────────────────────────────────────────────

  it("credit card: descriptive name + last4 → name is prefix", () => {
    expect(formatAccountDisplayName({ name: "IDFC First Millennia Credit Card", institution: "IDFC First Bank", last4: "2168" }))
      .toBe("IDFC First Millennia Credit Card (•••• 2168)");
  });

  it("credit card: descriptive name + institution, no last4 → name shown alone", () => {
    expect(formatAccountDisplayName({ name: "IDFC First Power Plus Credit Card", institution: "IDFC First Bank", last4: null }))
      .toBe("IDFC First Power Plus Credit Card");
  });

  it("credit card: name + last4, no institution → name + suffix", () => {
    expect(formatAccountDisplayName({ name: "ICICI Credit Card", institution: null, last4: "9999" }))
      .toBe("ICICI Credit Card (•••• 9999)");
  });

  it("credit card: name only → name shown alone", () => {
    expect(formatAccountDisplayName({ name: "HDFC Pixel Pay Credit Card", institution: null, last4: null }))
      .toBe("HDFC Pixel Pay Credit Card");
  });

  // ── Owner decision: institution must NEVER replace the user's name ──────────

  it("institution differs from name: account name is always used as prefix", () => {
    expect(
      formatAccountDisplayName({
        name: "IDFC First Millennia Credit Card",
        institution: "IDFC First Bank Credit Card",
        last4: "3015",
      }),
    ).toBe("IDFC First Millennia Credit Card (•••• 3015)");
  });

  it("institution differs from name, no last4: account name shown, institution ignored", () => {
    expect(
      formatAccountDisplayName({
        name: "IDFC First Power Plus Credit Card",
        institution: "IDFC First Bank Credit Card",
        last4: null,
      }),
    ).toBe("IDFC First Power Plus Credit Card");
  });

  it("institution is 'IDFC First Bank Credit Card', name is 'IDFC First Digital UPI': name wins", () => {
    expect(
      formatAccountDisplayName({
        name: "IDFC First Digital Credit Card for UPI",
        institution: "IDFC First Bank Credit Card",
        last4: "2168",
      }),
    ).toBe("IDFC First Digital Credit Card for UPI (•••• 2168)");
  });

  // ── Edge cases ──────────────────────────────────────────────────────────────

  it("preserves leading zeroes in last4", () => {
    expect(formatAccountDisplayName({ name: "SBI Savings Account", institution: "SBI", last4: "0001" }))
      .toBe("SBI Savings Account (•••• 0001)");
  });

  it("preserves leading zero pairs", () => {
    expect(formatAccountDisplayName({ name: "Axis Bank Savings", institution: "Axis Bank", last4: "0100" }))
      .toBe("Axis Bank Savings (•••• 0100)");
  });

  it("last4 with all zeros: 0000", () => {
    expect(formatAccountDisplayName({ name: "My Savings Account", institution: "SBI", last4: "0000" }))
      .toBe("My Savings Account (•••• 0000)");
  });

  it("legacy account with undefined institution and last4 → name shown alone", () => {
    expect(formatAccountDisplayName({ name: "Old Account", institution: undefined, last4: undefined }))
      .toBe("Old Account");
  });

  it("empty string institution is ignored, last4 is shown", () => {
    expect(formatAccountDisplayName({ name: "My Bank Account", institution: "", last4: "1234" }))
      .toBe("My Bank Account (•••• 1234)");
  });

  it("whitespace-only institution is ignored, name shown alone", () => {
    expect(formatAccountDisplayName({ name: "My Bank Account", institution: "   ", last4: null }))
      .toBe("My Bank Account");
  });

  it("empty string last4 is treated as absent", () => {
    expect(formatAccountDisplayName({ name: "My Bank Account", institution: null, last4: "" }))
      .toBe("My Bank Account");
  });

  it("whitespace-only last4 is treated as absent", () => {
    expect(formatAccountDisplayName({ name: "My Bank Account", institution: null, last4: "   " }))
      .toBe("My Bank Account");
  });

  it("cash account with name only → name shown alone", () => {
    expect(formatAccountDisplayName({ name: "Cash", institution: null, last4: null }))
      .toBe("Cash");
  });

  it("name already matches institution: name is still used as prefix", () => {
    expect(formatAccountDisplayName({ name: "HDFC Bank", institution: "HDFC Bank", last4: "8584" }))
      .toBe("HDFC Bank (•••• 8584)");
  });

  it("institution name that includes digits: name used, institution irrelevant", () => {
    expect(formatAccountDisplayName({ name: "My Savings Account", institution: "HDFC 123", last4: null }))
      .toBe("My Savings Account");
  });

  // ── Disambiguation: multiple cards from same institution ────────────────────

  it("two IDFC First cards: different names and different last4 produce distinct strings", () => {
    const millennia = formatAccountDisplayName({
      name: "IDFC First Millennia Credit Card",
      institution: "IDFC First Bank Credit Card",
      last4: "3015",
    });
    const powerPlus = formatAccountDisplayName({
      name: "IDFC First Power Plus Credit Card",
      institution: "IDFC First Bank Credit Card",
      last4: "8153",
    });
    expect(millennia).toBe("IDFC First Millennia Credit Card (•••• 3015)");
    expect(powerPlus).toBe("IDFC First Power Plus Credit Card (•••• 8153)");
    expect(millennia).not.toBe(powerPlus);
  });

  it("two HDFC accounts: different names, different last4 produce distinct strings", () => {
    const a = formatAccountDisplayName({ name: "HDFC Savings Account", institution: "HDFC Bank", last4: "8584" });
    const b = formatAccountDisplayName({ name: "HDFC Salary Account", institution: "HDFC Bank", last4: "1234" });
    expect(a).toBe("HDFC Savings Account (•••• 8584)");
    expect(b).toBe("HDFC Salary Account (•••• 1234)");
    expect(a).not.toBe(b);
  });

  it("two accounts same institution, no last4: distinct names produce distinct strings", () => {
    const savings = formatAccountDisplayName({ name: "HDFC Savings Account", institution: "HDFC Bank", last4: null });
    const salary = formatAccountDisplayName({ name: "HDFC Salary Account", institution: "HDFC Bank", last4: null });
    expect(savings).toBe("HDFC Savings Account");
    expect(salary).toBe("HDFC Salary Account");
    expect(savings).not.toBe(salary);
  });

  it("three IDFC First cards distinguishable by name even without last4", () => {
    const digital = formatAccountDisplayName({ name: "IDFC First Digital Credit Card for UPI", institution: "IDFC First Bank Credit Card", last4: null });
    const millennia = formatAccountDisplayName({ name: "IDFC First Millennia Credit Card", institution: "IDFC First Bank Credit Card", last4: null });
    const powerPlus = formatAccountDisplayName({ name: "IDFC First Power Plus Credit Card", institution: "IDFC First Bank Credit Card", last4: null });
    expect(digital).toBe("IDFC First Digital Credit Card for UPI");
    expect(millennia).toBe("IDFC First Millennia Credit Card");
    expect(powerPlus).toBe("IDFC First Power Plus Credit Card");
    expect(new Set([digital, millennia, powerPlus]).size).toBe(3);
  });

  // ── No sensitive data leakage ───────────────────────────────────────────────

  it("does not emit more than 4 consecutive digits in output", () => {
    const result = formatAccountDisplayName({ name: "My Account", institution: null, last4: "1234" });
    expect(result).not.toMatch(/\d{5,}/);
  });

  it("last4 is shown with •••• mask prefix, never naked", () => {
    const result = formatAccountDisplayName({ name: "My Account", institution: null, last4: "5678" });
    expect(result).toContain("•••• 5678");
    expect(result).not.toMatch(/^5678/);
  });
});

describe("formatAccountDisplayNameAriaLabel", () => {
  it("space-separates the last4 digits so a screen reader spells them out", () => {
    expect(formatAccountDisplayNameAriaLabel({ name: "SBI Salary Account", institution: null, last4: "0012" }))
      .toBe("SBI Salary Account (•••• 0 0 1 2)");
  });

  it("preserves leading zeroes when space-separated", () => {
    expect(formatAccountDisplayNameAriaLabel({ name: "My Account", institution: null, last4: "0001" }))
      .toBe("My Account (•••• 0 0 0 1)");
  });

  it("returns the plain name, unchanged, when last4 is absent", () => {
    expect(formatAccountDisplayNameAriaLabel({ name: "Cash", institution: null, last4: null }))
      .toBe("Cash");
  });

  it("matches formatAccountDisplayName exactly except for the space-separated digits", () => {
    const acc = { name: "HDFC Savings Account", institution: "HDFC Bank", last4: "8584" };
    expect(formatAccountDisplayName(acc)).toBe("HDFC Savings Account (•••• 8584)");
    expect(formatAccountDisplayNameAriaLabel(acc)).toBe("HDFC Savings Account (•••• 8 5 8 4)");
  });
});

// ── Prompt 9 (Financial Identity Privacy): the AI-provider-safe projection
// never carries the "•••• LAST4" suffix, regardless of what formatAccountDisplayName
// (the in-app display formatter, unchanged above) would show. ──────────────
describe("formatAccountNameForAi", () => {
  // formatAccountNameForAi's parameter type only declares `name`, so callers
  // (production code) pass a full AccountRow-shaped variable -- these tests
  // do the same via a typed const rather than an inline literal, since an
  // inline literal with extra properties would fail TS's excess-property check.
  function account(overrides: AccountDisplayInput): AccountDisplayInput {
    return overrides;
  }

  it("returns the plain name, never the last4 suffix, when last4 is set", () => {
    expect(formatAccountNameForAi(account({ name: "HDFC Savings Account", institution: "HDFC Bank", last4: "8584" })))
      .toBe("HDFC Savings Account");
  });

  it("returns the plain name when last4 is null", () => {
    expect(formatAccountNameForAi(account({ name: "HDFC Savings Account", institution: "HDFC Bank", last4: null })))
      .toBe("HDFC Savings Account");
  });

  it("returns the plain name when institution is set and last4 is set (institution is also never appended)", () => {
    expect(formatAccountNameForAi(account({ name: "IDFC First Millennia Credit Card", institution: "IDFC First Bank", last4: "2168" })))
      .toBe("IDFC First Millennia Credit Card");
  });

  it("never emits the •••• mask marker for any input", () => {
    const result = formatAccountNameForAi(account({ name: "ICICI Credit Card", institution: "ICICI Bank", last4: "9999" }));
    expect(result).not.toContain("••••");
    expect(result).not.toContain("9999");
  });

  it("two cards sharing a name and institution are not disambiguated by this projection (id must do that instead)", () => {
    const card1 = formatAccountNameForAi(account({ name: "HDFC Regalia", institution: "HDFC Bank", last4: "1111" }));
    const card2 = formatAccountNameForAi(account({ name: "HDFC Regalia", institution: "HDFC Bank", last4: "2222" }));
    expect(card1).toBe("HDFC Regalia");
    expect(card2).toBe("HDFC Regalia");
    expect(card1).toBe(card2);
  });

  it("is independent of formatAccountDisplayName -- same input, deliberately different output", () => {
    const acc = account({ name: "SBI Salary Account", institution: null, last4: "0012" });
    expect(formatAccountDisplayName(acc)).toBe("SBI Salary Account (•••• 0012)");
    expect(formatAccountNameForAi(acc)).toBe("SBI Salary Account");
  });
});
