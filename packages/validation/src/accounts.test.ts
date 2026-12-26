import { describe, expect, it } from "vitest";
import { createAccountSchema, updateAccountSchema } from "./accounts.js";

const base = { name: "HDFC Bank", currency: "INR" };

// Bank and credit_card accounts require institution and last4.
// Other account types (cash, investment) do not have these fields.
const bankBase = { ...base, institution: "HDFC Bank", last4: "8584" };
const ccBase = { ...base, institution: "HDFC Bank", last4: "1234" };

describe("createAccountSchema — bank", () => {
  it("accepts a valid bank account", () => {
    expect(createAccountSchema.safeParse({ ...bankBase, type: "bank", balanceMinor: 500000 }).success).toBe(true);
  });

  it("allows a negative balance (overdraft is a legitimate bank state)", () => {
    expect(createAccountSchema.safeParse({ ...bankBase, type: "bank", balanceMinor: -1000 }).success).toBe(true);
  });

  it("allows zero balance", () => {
    expect(createAccountSchema.safeParse({ ...bankBase, type: "bank", balanceMinor: 0 }).success).toBe(true);
  });

  it("allows a very large balance up to the cap", () => {
    expect(
      createAccountSchema.safeParse({ ...bankBase, type: "bank", balanceMinor: 1_000_000_000_000 }).success,
    ).toBe(true);
  });

  it("rejects a balance over the cap", () => {
    expect(
      createAccountSchema.safeParse({ ...bankBase, type: "bank", balanceMinor: 1_000_000_000_001 }).success,
    ).toBe(false);
  });

  it("rejects a non-integer balance (fractional minor units are impossible)", () => {
    expect(createAccountSchema.safeParse({ ...bankBase, type: "bank", balanceMinor: 100.5 }).success).toBe(false);
  });

  it("rejects a missing name", () => {
    expect(
      createAccountSchema.safeParse({ type: "bank", currency: "INR", balanceMinor: 0, name: "", institution: "HDFC Bank", last4: "8584" }).success,
    ).toBe(false);
  });

  it("rejects an invalid currency code", () => {
    expect(
      createAccountSchema.safeParse({ ...bankBase, currency: "Rupee", type: "bank", balanceMinor: 0 }).success,
    ).toBe(false);
  });

  it("rejects an unsupported account type", () => {
    expect(createAccountSchema.safeParse({ ...bankBase, type: "crypto", balanceMinor: 0 }).success).toBe(false);
  });

  // ── institution and last4 — bank ─────────────────────────────────────────

  it("rejects a bank account without institution", () => {
    expect(
      createAccountSchema.safeParse({ ...base, type: "bank", balanceMinor: 0, last4: "8584" }).success,
    ).toBe(false);
  });

  it("rejects a bank account without last4", () => {
    expect(
      createAccountSchema.safeParse({ ...base, type: "bank", balanceMinor: 0, institution: "HDFC Bank" }).success,
    ).toBe(false);
  });

  it("preserves leading zeroes in last4", () => {
    const result = createAccountSchema.safeParse({ ...base, type: "bank", balanceMinor: 0, institution: "SBI", last4: "0012" });
    expect(result.success).toBe(true);
    if (result.success && result.data.type === "bank") expect(result.data.last4).toBe("0012");
  });

  it("accepts all-zero last4 (a valid card suffix)", () => {
    expect(
      createAccountSchema.safeParse({ ...base, type: "bank", balanceMinor: 0, institution: "Axis Bank", last4: "0000" }).success,
    ).toBe(true);
  });

  it("rejects a last4 that is 3 digits (too short)", () => {
    expect(
      createAccountSchema.safeParse({ ...bankBase, type: "bank", balanceMinor: 0, last4: "858" }).success,
    ).toBe(false);
  });

  it("rejects a last4 that is 5 digits (too long)", () => {
    expect(
      createAccountSchema.safeParse({ ...bankBase, type: "bank", balanceMinor: 0, last4: "85840" }).success,
    ).toBe(false);
  });

  it("rejects a last4 containing a space", () => {
    expect(
      createAccountSchema.safeParse({ ...bankBase, type: "bank", balanceMinor: 0, last4: "8 84" }).success,
    ).toBe(false);
  });

  it("rejects a last4 containing a letter", () => {
    expect(
      createAccountSchema.safeParse({ ...bankBase, type: "bank", balanceMinor: 0, last4: "858X" }).success,
    ).toBe(false);
  });

  it("rejects Unicode decimal lookalike digits (Arabic-Indic)", () => {
    // ١٢٣٤ are Arabic-Indic digits 1234 — not ASCII
    expect(
      createAccountSchema.safeParse({ ...bankBase, type: "bank", balanceMinor: 0, last4: "١٢٣٤" }).success,
    ).toBe(false);
  });

  it("rejects Unicode fullwidth digits", () => {
    // １２３４ are fullwidth 1234
    expect(
      createAccountSchema.safeParse({ ...bankBase, type: "bank", balanceMinor: 0, last4: "１２３４" }).success,
    ).toBe(false);
  });

  it("rejects an empty institution name", () => {
    expect(
      createAccountSchema.safeParse({ ...base, type: "bank", balanceMinor: 0, institution: "", last4: "8584" }).success,
    ).toBe(false);
  });

  it("rejects a whitespace-only institution name", () => {
    expect(
      createAccountSchema.safeParse({ ...base, type: "bank", balanceMinor: 0, institution: "   ", last4: "8584" }).success,
    ).toBe(false);
  });

  it("rejects an institution name that is too long (> 100 chars)", () => {
    expect(
      createAccountSchema.safeParse({ ...base, type: "bank", balanceMinor: 0, institution: "A".repeat(101), last4: "8584" }).success,
    ).toBe(false);
  });

  it("accepts an institution name at the maximum length (100 chars)", () => {
    expect(
      createAccountSchema.safeParse({ ...base, type: "bank", balanceMinor: 0, institution: "A".repeat(100), last4: "8584" }).success,
    ).toBe(true);
  });

  it("trims leading/trailing whitespace from institution name", () => {
    const result = createAccountSchema.safeParse({ ...base, type: "bank", balanceMinor: 0, institution: "  HDFC Bank  ", last4: "8584" });
    expect(result.success).toBe(true);
    if (result.success && result.data.type === "bank") expect(result.data.institution).toBe("HDFC Bank");
  });
});

describe("createAccountSchema — cash", () => {
  it("accepts a valid cash account", () => {
    expect(createAccountSchema.safeParse({ ...base, type: "cash", balanceMinor: 200000 }).success).toBe(true);
  });

  it("rejects a negative cash balance (no overdraft concept for physical cash)", () => {
    expect(createAccountSchema.safeParse({ ...base, type: "cash", balanceMinor: -1 }).success).toBe(false);
  });

  it("allows zero cash balance", () => {
    expect(createAccountSchema.safeParse({ ...base, type: "cash", balanceMinor: 0 }).success).toBe(true);
  });

  it("does not accept institution or last4 (cash accounts have no card identity)", () => {
    // Discriminated union strips unrecognised keys — institution/last4 are not in cash schema
    const result = createAccountSchema.safeParse({ ...base, type: "cash", balanceMinor: 0, institution: "Any Bank", last4: "1234" });
    expect(result.success).toBe(true);
    if (result.success) {
      expect("institution" in result.data).toBe(false);
      expect("last4" in result.data).toBe(false);
    }
  });
});

describe("createAccountSchema — credit_card", () => {
  it("accepts a valid credit card", () => {
    expect(
      createAccountSchema.safeParse({
        ...ccBase,
        type: "credit_card",
        creditLimitMinor: 10_00000,
        creditUsedMinor: 2_00000,
      }).success,
    ).toBe(true);
  });

  it("accepts independent statement, due-day, and following-month settings", () => {
    expect(createAccountSchema.safeParse({
      ...ccBase,
      type: "credit_card",
      creditLimitMinor: 10_00000,
      creditUsedMinor: 0,
      statementCloseDay: 20,
      paymentDueDay: 5,
      dueDateRelationship: "following_month",
    }).success).toBe(true);
  });

  it("requires both limit and used (the DB check constraint requires both together)", () => {
    expect(
      createAccountSchema.safeParse({ ...ccBase, type: "credit_card", creditLimitMinor: 10_00000 }).success,
    ).toBe(false);
  });

  it("rejects a negative credit limit", () => {
    expect(
      createAccountSchema.safeParse({
        ...ccBase,
        type: "credit_card",
        creditLimitMinor: -1,
        creditUsedMinor: 0,
      }).success,
    ).toBe(false);
  });

  it("does not accept bank-only fields (balanceMinor) on a credit card", () => {
    const result = createAccountSchema.safeParse({
      ...ccBase,
      type: "credit_card",
      creditLimitMinor: 10_00000,
      creditUsedMinor: 0,
      balanceMinor: 500,
    });
    // discriminatedUnion strips/rejects unrecognized keys per the matched variant
    expect(result.success).toBe(true);
    if (result.success) expect("balanceMinor" in result.data).toBe(false);
  });

  // ── institution and last4 — credit_card ──────────────────────────────────

  it("rejects a credit card without institution", () => {
    expect(
      createAccountSchema.safeParse({ ...base, type: "credit_card", creditLimitMinor: 10_00000, creditUsedMinor: 0, last4: "2168" }).success,
    ).toBe(false);
  });

  it("rejects a credit card without last4", () => {
    expect(
      createAccountSchema.safeParse({ ...base, type: "credit_card", creditLimitMinor: 10_00000, creditUsedMinor: 0, institution: "IDFC FIRST Bank" }).success,
    ).toBe(false);
  });

  it("preserves leading zeroes in last4 for credit cards", () => {
    const result = createAccountSchema.safeParse({
      ...base, type: "credit_card", creditLimitMinor: 10_00000, creditUsedMinor: 0, institution: "ICICI Bank", last4: "0056",
    });
    expect(result.success).toBe(true);
    if (result.success && result.data.type === "credit_card") expect(result.data.last4).toBe("0056");
  });

  it("rejects a last4 that is not exactly 4 digits for credit cards", () => {
    expect(
      createAccountSchema.safeParse({ ...base, type: "credit_card", creditLimitMinor: 10_00000, creditUsedMinor: 0, institution: "Axis Bank", last4: "12" }).success,
    ).toBe(false);
  });
});

describe("createAccountSchema — investment", () => {
  it("accepts a valid investment account", () => {
    expect(
      createAccountSchema.safeParse({ ...base, type: "investment", marketValueMinor: 500000 }).success,
    ).toBe(true);
  });

  it("rejects a negative market value", () => {
    expect(
      createAccountSchema.safeParse({ ...base, type: "investment", marketValueMinor: -1 }).success,
    ).toBe(false);
  });

  it("allows zero market value (a newly-opened, unfunded investment account)", () => {
    expect(
      createAccountSchema.safeParse({ ...base, type: "investment", marketValueMinor: 0 }).success,
    ).toBe(true);
  });
});

describe("updateAccountSchema", () => {
  it("accepts a name-only update", () => {
    expect(updateAccountSchema.safeParse({ name: "New Name" }).success).toBe(true);
  });

  it("accepts an empty patch (no-op update)", () => {
    expect(updateAccountSchema.safeParse({}).success).toBe(true);
  });

  it("rejects an empty-string name", () => {
    expect(updateAccountSchema.safeParse({ name: "" }).success).toBe(false);
  });

  it("does not accept a type or currency change (unspecified policy, deliberately not allowed)", () => {
    const result = updateAccountSchema.safeParse({ name: "X", type: "cash", currency: "USD" });
    expect(result.success).toBe(true);
    if (result.success) {
      expect("type" in result.data).toBe(false);
      expect("currency" in result.data).toBe(false);
    }
  });

  // ── institution and last4 — update ───────────────────────────────────────

  it("accepts updating institution alone", () => {
    expect(updateAccountSchema.safeParse({ institution: "HDFC Bank" }).success).toBe(true);
  });

  it("accepts updating last4 alone", () => {
    expect(updateAccountSchema.safeParse({ last4: "9999" }).success).toBe(true);
  });

  it("accepts updating institution and last4 together (identity completion)", () => {
    expect(updateAccountSchema.safeParse({ institution: "ICICI Bank", last4: "2168" }).success).toBe(true);
  });

  it("allows omitting institution and last4 (preserves existing null values for legacy accounts)", () => {
    expect(updateAccountSchema.safeParse({ name: "My Bank Account" }).success).toBe(true);
  });

  it("rejects an invalid last4 in update (3 digits)", () => {
    expect(updateAccountSchema.safeParse({ last4: "123" }).success).toBe(false);
  });

  it("rejects a last4 with Unicode digits in update", () => {
    expect(updateAccountSchema.safeParse({ last4: "١٢٣٤" }).success).toBe(false);
  });

  it("rejects an empty institution in update", () => {
    expect(updateAccountSchema.safeParse({ institution: "" }).success).toBe(false);
  });

  it("preserves leading zeroes in last4 through update", () => {
    const result = updateAccountSchema.safeParse({ last4: "0034" });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.last4).toBe("0034");
  });

  // ── Explicit null = intentional clear ────────────────────────────────────

  it("accepts null institution (explicit clear)", () => {
    expect(updateAccountSchema.safeParse({ institution: null }).success).toBe(true);
  });

  it("accepts null last4 (explicit clear)", () => {
    expect(updateAccountSchema.safeParse({ last4: null }).success).toBe(true);
  });

  it("accepts null for both institution and last4 (clear both)", () => {
    const result = updateAccountSchema.safeParse({ institution: null, last4: null });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.institution).toBeNull();
      expect(result.data.last4).toBeNull();
    }
  });

  it("distinguishes null (clear) from undefined (omit): null is present in parsed data", () => {
    const withNull = updateAccountSchema.safeParse({ institution: null });
    const withUndefined = updateAccountSchema.safeParse({});
    expect(withNull.success).toBe(true);
    expect(withUndefined.success).toBe(true);
    if (withNull.success) expect("institution" in withNull.data).toBe(true);
    // undefined/omitted: institution key may or may not be present (optional)
    if (withUndefined.success) {
      if ("institution" in withUndefined.data) {
        expect(withUndefined.data.institution).toBeUndefined();
      }
    }
  });

  it("rejects 5-digit last4 in update", () => {
    expect(updateAccountSchema.safeParse({ last4: "12345" }).success).toBe(false);
  });

  it("rejects last4 with spaces", () => {
    expect(updateAccountSchema.safeParse({ last4: "12 4" }).success).toBe(false);
  });

  it("rejects last4 with hyphens", () => {
    expect(updateAccountSchema.safeParse({ last4: "12-4" }).success).toBe(false);
  });

  it("rejects last4 with letters", () => {
    expect(updateAccountSchema.safeParse({ last4: "12a4" }).success).toBe(false);
  });
});
