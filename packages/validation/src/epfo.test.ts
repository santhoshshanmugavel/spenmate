import { describe, expect, it } from "vitest";
import { createEpfoAccountSchema } from "./epfo.js";

// EPFO is one of the three account types (cash, investment, epfo) that
// migration 20261225000002 documents as having no issuing institution --
// this schema has no institution/last4 fields at all, unlike bank/
// credit_card's createBankAccountSchema/createCreditCardAccountSchema in
// accounts.ts. These tests lock in that EPFO account creation never
// requires institution/last4, exactly as before the B2 restoration.
describe("createEpfoAccountSchema — never requires institution/last4", () => {
  it("accepts a valid EPFO account with no institution or last4 fields", () => {
    const result = createEpfoAccountSchema.safeParse({
      name: "EPFO",
      currency: "INR",
      openingBalanceMinor: 842500,
      asOf: "2026-01-01T00:00:00.000Z",
    });
    expect(result.success).toBe(true);
  });

  it("strips institution/last4 even if supplied — they are not part of this schema", () => {
    const result = createEpfoAccountSchema.safeParse({
      name: "EPFO",
      currency: "INR",
      openingBalanceMinor: 842500,
      asOf: "2026-01-01T00:00:00.000Z",
      institution: "Should be ignored",
      last4: "9999",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect("institution" in result.data).toBe(false);
      expect("last4" in result.data).toBe(false);
    }
  });
});
