import { describe, expect, it } from "vitest";
import {
  acceptGmailCandidateSchema,
  createExpenseSchema,
  createItemizedExpenseSchema,
  createIncomeSchema,
  createTransactionSchema,
  createTransferSchema,
  updateTransactionSchema,
  updateItemizedTransactionSchema,
} from "./transactions.js";

const accountId = "ea690459-1cda-4b03-860a-9fb65dec3406";
const accountId2 = "97126e31-f576-4e29-8036-eafe20d4dc5e";
const categoryId = "289f5e56-21a8-4ee0-865f-c02c11f4d874";
const categoryId2 = "fcb6dedf-dbf8-43f5-a6d5-50981a816ea3";

describe("createItemizedExpenseSchema", () => {
  const valid = {
    kind: "expense" as const,
    accountId,
    amountMinor: 45000,
    merchant: "Instamart",
    occurredAt: "2026-08-25",
    items: [
      { name: "Milk", amountMinor: 6000, categoryId },
      { name: "Biscuits", amountMinor: 8000, categoryId: categoryId2, brand: "Britannia" },
      { name: "Tomatoes", amountMinor: 4000, categoryId },
      { name: "Shampoo", amountMinor: 27000, categoryId: categoryId2 },
    ],
  };

  it("accepts a reconciled itemized purchase", () => {
    expect(createItemizedExpenseSchema.safeParse(valid).success).toBe(true);
  });

  it("rejects a parent total that does not equal item amounts", () => {
    expect(createItemizedExpenseSchema.safeParse({ ...valid, amountMinor: 44999 }).success).toBe(false);
  });

  it("rejects empty items, missing names/categories, and invalid amounts", () => {
    expect(createItemizedExpenseSchema.safeParse({ ...valid, items: [] }).success).toBe(false);
    expect(createItemizedExpenseSchema.safeParse({
      ...valid,
      items: [{ name: " ", amountMinor: 100, categoryId }],
      amountMinor: 100,
    }).success).toBe(false);
    expect(createItemizedExpenseSchema.safeParse({
      ...valid,
      items: [{ name: "Milk", amountMinor: 0, categoryId }],
      amountMinor: 0,
    }).success).toBe(false);
  });
});

describe("updateItemizedTransactionSchema", () => {
  it("rejects duplicate existing item ids", () => {
    const id = "087f4d94-8974-49ef-b573-132ce00b749f";
    const parsed = updateItemizedTransactionSchema.safeParse({
      accountId,
      amountMinor: 200,
      occurredAt: "2026-08-25",
      items: [
        { id, name: "Milk", amountMinor: 100, categoryId },
        { id, name: "Bread", amountMinor: 100, categoryId },
      ],
    });
    expect(parsed.success).toBe(false);
  });
});

describe("createExpenseSchema", () => {
  it("accepts a valid expense", () => {
    const result = createExpenseSchema.safeParse({
      kind: "expense",
      accountId,
      categoryId,
      amountMinor: 50000,
      merchant: "Swiggy",
      occurredAt: "2026-08-25",
    });
    expect(result.success).toBe(true);
  });

  it("rejects a missing category (invariant: income/expense require a category)", () => {
    const result = createExpenseSchema.safeParse({
      kind: "expense",
      accountId,
      amountMinor: 50000,
      occurredAt: "2026-08-25",
    });
    expect(result.success).toBe(false);
  });

  it("rejects zero amount (invariant #2: amount_minor > 0)", () => {
    const result = createExpenseSchema.safeParse({
      kind: "expense",
      accountId,
      categoryId,
      amountMinor: 0,
      occurredAt: "2026-08-25",
    });
    expect(result.success).toBe(false);
  });

  it("rejects negative amount", () => {
    const result = createExpenseSchema.safeParse({
      kind: "expense",
      accountId,
      categoryId,
      amountMinor: -500,
      occurredAt: "2026-08-25",
    });
    expect(result.success).toBe(false);
  });

  it("rejects a non-integer amount (never floating point)", () => {
    const result = createExpenseSchema.safeParse({
      kind: "expense",
      accountId,
      categoryId,
      amountMinor: 500.5,
      occurredAt: "2026-08-25",
    });
    expect(result.success).toBe(false);
  });

  it("rejects an unreasonably large amount", () => {
    const result = createExpenseSchema.safeParse({
      kind: "expense",
      accountId,
      categoryId,
      amountMinor: 2_000_000_000_000,
      occurredAt: "2026-08-25",
    });
    expect(result.success).toBe(false);
  });

  it("rejects an invalid date", () => {
    const result = createExpenseSchema.safeParse({
      kind: "expense",
      accountId,
      categoryId,
      amountMinor: 500,
      occurredAt: "not-a-date",
    });
    expect(result.success).toBe(false);
  });

  it("rejects a malformed accountId (not a uuid)", () => {
    const result = createExpenseSchema.safeParse({
      kind: "expense",
      accountId: "not-a-uuid",
      categoryId,
      amountMinor: 500,
      occurredAt: "2026-08-25",
    });
    expect(result.success).toBe(false);
  });
});

describe("createIncomeSchema", () => {
  it("accepts a valid income", () => {
    const result = createIncomeSchema.safeParse({
      kind: "income",
      accountId,
      categoryId,
      amountMinor: 2000000,
      occurredAt: "2026-08-25",
    });
    expect(result.success).toBe(true);
  });

  it("also requires a category (same rule as expense)", () => {
    const result = createIncomeSchema.safeParse({
      kind: "income",
      accountId,
      amountMinor: 2000000,
      occurredAt: "2026-08-25",
    });
    expect(result.success).toBe(false);
  });
});

describe("createTransferSchema", () => {
  it("accepts a valid transfer between two different accounts", () => {
    const result = createTransferSchema.safeParse({
      kind: "transfer",
      fromAccountId: accountId,
      toAccountId: accountId2,
      amountMinor: 100000,
      occurredAt: "2026-08-25",
    });
    expect(result.success).toBe(true);
  });

  it("rejects the same account on both sides", () => {
    const result = createTransferSchema.safeParse({
      kind: "transfer",
      fromAccountId: accountId,
      toAccountId: accountId,
      amountMinor: 100000,
      occurredAt: "2026-08-25",
    });
    expect(result.success).toBe(false);
  });

  it("has no categoryId field at all (invariant #4: transfer is never income/expense)", () => {
    const shape = createTransferSchema.def.shape as Record<string, unknown>;
    expect(shape.categoryId).toBeUndefined();
  });

  it("silently ignores an injected categoryId rather than accepting it (extra keys stripped)", () => {
    const result = createTransferSchema.safeParse({
      kind: "transfer",
      fromAccountId: accountId,
      toAccountId: accountId2,
      amountMinor: 100000,
      occurredAt: "2026-08-25",
      categoryId,
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect((result.data as Record<string, unknown>).categoryId).toBeUndefined();
    }
  });
});

describe("createTransactionSchema (discriminated union)", () => {
  it("discriminates correctly on kind", () => {
    const expense = createTransactionSchema.safeParse({
      kind: "expense",
      accountId,
      categoryId,
      amountMinor: 500,
      occurredAt: "2026-08-25",
    });
    const transfer = createTransactionSchema.safeParse({
      kind: "transfer",
      fromAccountId: accountId,
      toAccountId: accountId2,
      amountMinor: 500,
      occurredAt: "2026-08-25",
    });
    expect(expense.success).toBe(true);
    expect(transfer.success).toBe(true);
  });

  it("rejects an unsupported kind (e.g. goal_contribution -- created only via the Goals engine)", () => {
    const result = createTransactionSchema.safeParse({
      kind: "goal_contribution",
      accountId,
      amountMinor: 500,
      occurredAt: "2026-08-25",
    });
    expect(result.success).toBe(false);
  });
});

describe("updateTransactionSchema", () => {
  it("accepts a valid update", () => {
    const result = updateTransactionSchema.safeParse({
      accountId,
      categoryId,
      amountMinor: 750,
      occurredAt: "2026-08-25",
    });
    expect(result.success).toBe(true);
  });

  it("has no `type` field -- type is not editable", () => {
    const shape = updateTransactionSchema.shape as Record<string, unknown>;
    expect(shape.type).toBeUndefined();
  });

  it("rejects zero/negative amounts same as create", () => {
    expect(
      updateTransactionSchema.safeParse({ accountId, categoryId, amountMinor: 0, occurredAt: "2026-08-25" })
        .success,
    ).toBe(false);
  });
});

describe("acceptGmailCandidateSchema", () => {
  const candidateId = "d0000000-0000-4000-8000-000000000001";
  const valid = { candidateId, accountId, categoryId, amountMinor: 12345, occurredAt: "2026-12-11" };

  it("normalizes a date-only occurredAt exactly like createTransaction (IST midnight)", () => {
    const parsed = acceptGmailCandidateSchema.parse(valid);
    expect(parsed.occurredAt).toBe("2026-12-11T00:00:00+05:30");
    const viaCreate = createExpenseSchema.parse({ kind: "expense", ...valid, candidateId: undefined });
    expect(parsed.occurredAt).toBe(viaCreate.occurredAt);
  });

  it("keeps a full timestamp with its offset untouched", () => {
    const parsed = acceptGmailCandidateSchema.parse({ ...valid, occurredAt: "2026-12-11T23:45:10-05:00" });
    expect(parsed.occurredAt).toBe("2026-12-11T23:45:10-05:00");
  });

  it("requires integer, positive, bounded minor units", () => {
    for (const amountMinor of [0, -5, 12.5, 1_000_000_000_001, Number.NaN]) {
      expect(acceptGmailCandidateSchema.safeParse({ ...valid, amountMinor }).success).toBe(false);
    }
    expect(acceptGmailCandidateSchema.safeParse({ ...valid, amountMinor: 1_000_000_000_000 }).success).toBe(true);
  });

  it("requires UUID candidate, account and category ids", () => {
    for (const field of ["candidateId", "accountId", "categoryId"] as const) {
      expect(acceptGmailCandidateSchema.safeParse({ ...valid, [field]: "not-a-uuid" }).success).toBe(false);
    }
  });

  it("accepts null merchant and description: the shape the review form sends for empty fields", () => {
    // gmail-candidate-detail-sheet.tsx sends `values.merchant || null` and
    // `values.description || null`, and description defaults to "", so null is the
    // COMMON case, not an edge case.
    const parsed = acceptGmailCandidateSchema.parse({ ...valid, merchant: null, description: null });
    expect(parsed.merchant).toBeNull();
    expect(parsed.description).toBeNull();
    expect(acceptGmailCandidateSchema.safeParse({ ...valid }).success).toBe(true); // keys omitted entirely
    expect(acceptGmailCandidateSchema.safeParse({ ...valid, merchant: undefined }).success).toBe(true);
  });

  it("still rejects a non-string merchant or description", () => {
    for (const bad of [123, true, {}, []]) {
      expect(acceptGmailCandidateSchema.safeParse({ ...valid, merchant: bad }).success).toBe(false);
      expect(acceptGmailCandidateSchema.safeParse({ ...valid, description: bad }).success).toBe(false);
    }
  });

  it("bounds and trims merchant and description, and rejects an invalid date", () => {
    expect(acceptGmailCandidateSchema.safeParse({ ...valid, merchant: "m".repeat(121) }).success).toBe(false);
    expect(acceptGmailCandidateSchema.safeParse({ ...valid, description: "d".repeat(501) }).success).toBe(false);
    expect(acceptGmailCandidateSchema.parse({ ...valid, merchant: "  Asrin Store  " }).merchant).toBe("Asrin Store");
    expect(acceptGmailCandidateSchema.safeParse({ ...valid, occurredAt: "not a date" }).success).toBe(false);
  });

  it("does not accept a client-chosen transaction kind or item name", () => {
    const parsed = acceptGmailCandidateSchema.parse({ ...valid, kind: "income", itemName: "x" } as never);
    expect(parsed).not.toHaveProperty("kind");
    expect(parsed).not.toHaveProperty("itemName");
  });

  it("stays equivalent to the income validators (drift guard for the derivation)", () => {
    const samples: Array<Record<string, unknown>> = [
      valid,
      { ...valid, amountMinor: 0 },
      { ...valid, amountMinor: 12.5 },
      { ...valid, occurredAt: "nope" },
      { ...valid, merchant: "m".repeat(121) },
      { ...valid, description: "d".repeat(501) },
      { ...valid, accountId: "x" },
      { ...valid, categoryId: "x" },
    ];
    for (const sample of samples) {
      const fields = { ...sample };
      delete fields.candidateId;
      const viaAccept = acceptGmailCandidateSchema.safeParse(sample).success;
      const viaExpense = createExpenseSchema.safeParse({ kind: "expense", ...fields }).success;
      const viaIncome = createIncomeSchema.safeParse({ kind: "income", ...fields }).success;
      expect(viaExpense).toBe(viaIncome);
      expect(viaAccept).toBe(viaExpense);
    }
  });
});
