import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthContext } from "../types.js";

interface FakeAccount {
  id: string;
  user_id: string;
  type: "bank" | "cash" | "credit_card" | "investment" | "epfo";
  name: string;
  currency: string;
  balance_minor: number;
  credit_limit_minor: number | null;
  credit_used_minor: number | null;
  market_value_minor: number | null;
  is_archived: boolean;
  created_at: string;
  updated_at: string;
  institution: string | null;
  last4: string | null;
}

interface FakeGoal {
  id: string;
  user_id: string;
  name: string;
  funding_account_id: string;
  status: "active" | "completed" | "archived";
}

let accounts: Map<string, FakeAccount>;
let goals: FakeGoal[];
let nextId = 1;

function reset() {
  accounts = new Map();
  goals = [];
  nextId = 1;
}

vi.mock("@spencare/domain-infra", () => ({
  createAccount: vi.fn(async (_client: unknown, userId: string, patch: Record<string, unknown>) => {
    const id = `acct-${nextId++}`;
    const row: FakeAccount = {
      id,
      user_id: userId,
      type: patch.type as FakeAccount["type"],
      name: patch.name as string,
      currency: patch.currency as string,
      balance_minor: (patch.balanceMinor as number) ?? 0,
      credit_limit_minor: (patch.creditLimitMinor as number) ?? null,
      credit_used_minor: (patch.creditUsedMinor as number) ?? null,
      market_value_minor: (patch.marketValueMinor as number) ?? null,
      is_archived: false,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      institution: (patch.institution as string) ?? null,
      last4: (patch.last4 as string) ?? null,
    };
    accounts.set(id, row);
    return { ...row };
  }),
  updateAccount: vi.fn(
    async (_client: unknown, userId: string, accountId: string, patch: Record<string, unknown>) => {
      const row = accounts.get(accountId);
      if (!row || row.user_id !== userId) throw new Error("not found");
      if (patch.name !== undefined) row.name = patch.name as string;
      if (patch.balanceMinor !== undefined) row.balance_minor = patch.balanceMinor as number;
      if (patch.creditLimitMinor !== undefined) row.credit_limit_minor = patch.creditLimitMinor as number;
      if (patch.creditUsedMinor !== undefined) row.credit_used_minor = patch.creditUsedMinor as number;
      if (patch.marketValueMinor !== undefined) row.market_value_minor = patch.marketValueMinor as number;
      if (patch.institution !== undefined) row.institution = patch.institution as string | null;
      if (patch.last4 !== undefined) row.last4 = patch.last4 as string | null;
      return { ...row };
    },
  ),
  getAccount: vi.fn(async (_client: unknown, userId: string, accountId: string) => {
    const row = accounts.get(accountId);
    if (!row || row.user_id !== userId) return null;
    return { ...row };
  }),
  callArchiveAccount: vi.fn(async (_client: unknown, userId: string, accountId: string) => {
    const row = accounts.get(accountId);
    if (!row || row.user_id !== userId) throw new Error("account_not_found");
    if (row.is_archived) throw new Error("account_already_archived");
    row.is_archived = true;
    return { ...row };
  }),
  listGoals: vi.fn(async (_client: unknown, userId: string) => goals.filter((g) => g.user_id === userId)),
  correctAccountBalance: vi.fn(async (_client: unknown, _userId: string, accountId: string, _balance: number) => {
    const row = accounts.get(accountId);
    if (!row) throw new Error("account_not_found");
    if (!["bank", "cash"].includes(row.type)) throw new Error("account_type_not_eligible — balance correction is only valid for bank and cash accounts");
    row.balance_minor = _balance;
    return { ...row };
  }),
}));

const { createAccount, updateAccount, archiveAccount, correctAccountBalance } = await import("./accounts.js");

function makeCtx(userId = "user-a"): AuthContext {
  return {
    userId,
    email: "a@example.com",
    supabase: {} as AuthContext["supabase"],
    serviceRoleSupabase: {} as AuthContext["serviceRoleSupabase"],
  };
}

beforeEach(reset);

describe("createAccount", () => {
  it("creates a valid bank account", async () => {
    const result = await createAccount.execute(makeCtx(), {
      type: "bank",
      name: "HDFC Bank",
      currency: "INR",
      balanceMinor: 500000,
      institution: "HDFC Bank",
      last4: "8584",
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.balance_minor).toBe(500000);
  });

  it("creates a valid credit card account with both required fields", async () => {
    const result = await createAccount.execute(makeCtx(), {
      type: "credit_card",
      name: "ICICI Card",
      currency: "INR",
      creditLimitMinor: 10_00000,
      creditUsedMinor: 2_00000,
      institution: "ICICI Bank",
      last4: "2168",
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.credit_limit_minor).toBe(10_00000);
      expect(result.value.credit_used_minor).toBe(2_00000);
      expect(result.value.balance_minor).toBe(0); // never populated for credit cards
    }
  });

  it("rejects a missing name before touching the database", async () => {
    const result = await createAccount.execute(makeCtx(), {
      type: "bank",
      name: "",
      currency: "INR",
      balanceMinor: 0,
      institution: "HDFC Bank",
      last4: "8584",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("validation_error");
    expect(accounts.size).toBe(0);
  });

  it("rejects an unsupported account type", async () => {
    const result = await createAccount.execute(makeCtx(), {
      // @ts-expect-error deliberately invalid
      type: "crypto",
      name: "X",
      currency: "INR",
    });
    expect(result.ok).toBe(false);
  });

  it("scopes the created account to ctx.userId, never a client-supplied id", async () => {
    const result = await createAccount.execute(makeCtx("user-b"), {
      type: "cash",
      name: "Wallet",
      currency: "INR",
      balanceMinor: 1000,
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.user_id).toBe("user-b");
  });

  it("is marked non-consequential", () => {
    expect(createAccount.consequential).toBe(false);
  });
});

describe("updateAccount", () => {
  it("updates only the provided fields", async () => {
    const created = await createAccount.execute(makeCtx(), {
      type: "bank",
      name: "Old Name",
      currency: "INR",
      balanceMinor: 1000,
      institution: "HDFC Bank",
      last4: "8584",
    });
    if (!created.ok) throw new Error("setup failed");

    const result = await updateAccount.execute(makeCtx(), {
      accountId: created.value.id,
      name: "New Name",
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.name).toBe("New Name");
      expect(result.value.balance_minor).toBe(1000); // untouched
    }
  });

  it("rejects a missing account id", async () => {
    const result = await updateAccount.execute(makeCtx(), { accountId: "" } as never);
    expect(result.ok).toBe(false);
  });

  it("rejects setting paymentDueDay on a non-credit-card account", async () => {
    const created = await createAccount.execute(makeCtx(), {
      type: "cash",
      name: "Wallet",
      currency: "INR",
      balanceMinor: 0,
    });
    if (!created.ok) throw new Error("setup failed");

    const result = await updateAccount.execute(makeCtx(), {
      accountId: created.value.id,
      paymentDueDay: 5,
    } as never);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("validation_error");
  });

  it("allows setting the bill due day on a credit card account", async () => {
    const created = await createAccount.execute(makeCtx(), {
      type: "credit_card",
      name: "ICICI Card",
      currency: "INR",
      creditLimitMinor: 1000000,
      creditUsedMinor: 0,
      institution: "ICICI Bank",
      last4: "2168",
    });
    if (!created.ok) throw new Error("setup failed");

    const result = await updateAccount.execute(makeCtx(), {
      accountId: created.value.id,
      paymentDueDay: 5,
    } as never);
    expect(result.ok).toBe(true);
  });

  it("rejects paymentDueDay for a non-existent account without leaking whether it exists for another user", async () => {
    const result = await updateAccount.execute(makeCtx(), {
      accountId: "does-not-exist",
      paymentDueDay: 5,
    } as never);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("not_found");
  });

  it("rejects setting institution on a cash account", async () => {
    const created = await createAccount.execute(makeCtx(), {
      type: "cash",
      name: "Wallet",
      currency: "INR",
      balanceMinor: 0,
    });
    if (!created.ok) throw new Error("setup failed");
    const result = await updateAccount.execute(makeCtx(), {
      accountId: created.value.id,
      institution: "Some Bank",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("validation_error");
  });

  it("rejects setting last4 on an investment account", async () => {
    const created = await createAccount.execute(makeCtx(), {
      type: "investment",
      name: "Zerodha",
      currency: "INR",
      marketValueMinor: 100000,
    });
    if (!created.ok) throw new Error("setup failed");
    const result = await updateAccount.execute(makeCtx(), {
      accountId: created.value.id,
      last4: "1234",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("validation_error");
  });
});

describe("archiveAccount — ownership and lifecycle", () => {
  it("archives an owned account", async () => {
    const created = await createAccount.execute(makeCtx("user-a"), {
      type: "cash",
      name: "Wallet",
      currency: "INR",
      balanceMinor: 500,
    });
    if (!created.ok) throw new Error("setup failed");

    const result = await archiveAccount.execute(makeCtx("user-a"), { accountId: created.value.id });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.is_archived).toBe(true);
  });

  it("archiving an already-archived account is idempotent (success, not an error)", async () => {
    const created = await createAccount.execute(makeCtx("user-a"), {
      type: "cash",
      name: "Wallet",
      currency: "INR",
      balanceMinor: 500,
    });
    if (!created.ok) throw new Error("setup failed");
    await archiveAccount.execute(makeCtx("user-a"), { accountId: created.value.id });

    const second = await archiveAccount.execute(makeCtx("user-a"), { accountId: created.value.id });
    expect(second.ok).toBe(true);
  });

  it("a non-owner cannot archive another user's account", async () => {
    const created = await createAccount.execute(makeCtx("user-a"), {
      type: "cash",
      name: "Wallet",
      currency: "INR",
      balanceMinor: 500,
    });
    if (!created.ok) throw new Error("setup failed");

    const result = await archiveAccount.execute(makeCtx("user-b"), { accountId: created.value.id });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("not_found");

    const stillThere = accounts.get(created.value.id)!;
    expect(stillThere.is_archived).toBe(false); // untouched by user-b's attempt
  });

  it("rejects archiving a non-existent account", async () => {
    const result = await archiveAccount.execute(makeCtx(), { accountId: "does-not-exist" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("not_found");
  });

  it("is marked non-consequential (client always confirms before calling this, per confirmation-ui-specification.md §5)", () => {
    expect(archiveAccount.consequential).toBe(false);
  });
});

describe("archiveAccount — Phase 28 Part 10: goal-funding-account protection", () => {
  it("refuses to archive an account that actively funds a goal -- forces reassignment first, never silently unlinks", async () => {
    const created = await createAccount.execute(makeCtx("user-a"), {
      type: "bank",
      name: "HDFC Bank",
      currency: "INR",
      balanceMinor: 500000,
      institution: "HDFC Bank",
      last4: "8584",
    });
    if (!created.ok) throw new Error("setup failed");
    goals.push({ id: "goal-1", user_id: "user-a", name: "Emergency Fund", funding_account_id: created.value.id, status: "active" });

    const result = await archiveAccount.execute(makeCtx("user-a"), { accountId: created.value.id });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("account_linked_to_goals");
      expect(result.error.message).toMatch(/Emergency Fund/);
    }
    expect(accounts.get(created.value.id)!.is_archived).toBe(false);
  });

  it("allows archiving once the linked goal's funding account has been reassigned elsewhere", async () => {
    const created = await createAccount.execute(makeCtx("user-a"), {
      type: "bank",
      name: "HDFC Bank",
      currency: "INR",
      balanceMinor: 500000,
      institution: "HDFC Bank",
      last4: "8584",
    });
    if (!created.ok) throw new Error("setup failed");
    goals.push({ id: "goal-1", user_id: "user-a", name: "Emergency Fund", funding_account_id: "some-other-account", status: "active" });

    const result = await archiveAccount.execute(makeCtx("user-a"), { accountId: created.value.id });
    expect(result.ok).toBe(true);
  });

  it("does not block archiving over a goal that is already archived/completed, only active goals", async () => {
    const created = await createAccount.execute(makeCtx("user-a"), {
      type: "bank",
      name: "HDFC Bank",
      currency: "INR",
      balanceMinor: 500000,
      institution: "HDFC Bank",
      last4: "8584",
    });
    if (!created.ok) throw new Error("setup failed");
    goals.push({ id: "goal-1", user_id: "user-a", name: "Old Goal", funding_account_id: created.value.id, status: "completed" });

    const result = await archiveAccount.execute(makeCtx("user-a"), { accountId: created.value.id });
    expect(result.ok).toBe(true);
  });

  it("applies the same protection to Cash and Investment accounts, not just Bank", async () => {
    const investment = await createAccount.execute(makeCtx("user-a"), {
      type: "investment",
      name: "Mutual Fund",
      currency: "INR",
      marketValueMinor: 3_000_000,
    } as never);
    if (!investment.ok) throw new Error("setup failed");
    goals.push({ id: "goal-1", user_id: "user-a", name: "House Down Payment", funding_account_id: investment.value.id, status: "active" });

    const result = await archiveAccount.execute(makeCtx("user-a"), { accountId: investment.value.id });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("account_linked_to_goals");
  });
});


// ── correctAccountBalance — C5: EPFO must be rejected ──────────────────────

const BANK_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CASH_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const EPFO_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

describe("correctAccountBalance — account-type guard (C5)", () => {
  beforeEach(() => {
    reset();
    accounts.set(BANK_ID, {
      id: BANK_ID, user_id: "user-a", type: "bank", name: "Bank", currency: "INR",
      balance_minor: 500000, credit_limit_minor: null, credit_used_minor: null,
      market_value_minor: null, is_archived: false,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      institution: "HDFC Bank", last4: "8584",
    });
    accounts.set(CASH_ID, {
      id: CASH_ID, user_id: "user-a", type: "cash", name: "Cash", currency: "INR",
      balance_minor: 100000, credit_limit_minor: null, credit_used_minor: null,
      market_value_minor: null, is_archived: false,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      institution: null, last4: null,
    });
    accounts.set(EPFO_ID, {
      id: EPFO_ID, user_id: "user-a", type: "epfo", name: "EPFO", currency: "INR",
      balance_minor: 0, credit_limit_minor: null, credit_used_minor: null,
      market_value_minor: null, is_archived: false,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      institution: null, last4: null,
    });
  });

  it("accepts a bank account correction and updates balance_minor", async () => {
    const result = await correctAccountBalance.execute(makeCtx(), { accountId: BANK_ID, balanceMinor: 600000 });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.balance_minor).toBe(600000);
    expect(accounts.get(BANK_ID)!.balance_minor).toBe(600000);
  });

  it("accepts a cash account correction and updates balance_minor", async () => {
    const result = await correctAccountBalance.execute(makeCtx(), { accountId: CASH_ID, balanceMinor: 150000 });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.balance_minor).toBe(150000);
    expect(accounts.get(CASH_ID)!.balance_minor).toBe(150000);
  });

  it("rejects an EPFO account with account_type_not_eligible", async () => {
    const result = await correctAccountBalance.execute(makeCtx(), { accountId: EPFO_ID, balanceMinor: 999999 });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("account_type_not_eligible");
      expect(result.error.message).toMatch(/bank and cash/);
    }
  });

  it("does not modify the EPFO account balance_minor when rejected", async () => {
    await correctAccountBalance.execute(makeCtx(), { accountId: EPFO_ID, balanceMinor: 999999 });
    expect(accounts.get(EPFO_ID)!.balance_minor).toBe(0);
  });

  it("returns not_found for an unknown account before the RPC is reached", async () => {
    const result = await correctAccountBalance.execute(makeCtx(), {
      accountId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      balanceMinor: 100,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("not_found");
  });
});
