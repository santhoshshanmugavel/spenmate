import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountRow } from "@spencare/domain-infra";
import type { UpdateAccountInput } from "@spencare/validation";
import type { AuthContext } from "../types.js";

type FakeAccount = AccountRow;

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
  vi.clearAllMocks();
  accounts = new Map();
  goals = [];
  nextId = 1;
}

/**
 * Real Supabase/Postgres errors are plain `{code, details, hint,
 * message}`-SHAPED OBJECTS, never genuine `Error` instances -- this
 * reproduces that shape so `mapUpdateAccountError`'s shape-safe
 * `extractErrorMessage` is exercised the same way a live trigger
 * rejection from `enforce_account_identity_contract()` would hit it.
 */
function pgError(message: string) {
  return { code: "P0001", details: null, hint: null, message };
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
      card_network: (patch.cardNetwork as string) ?? null,
      statement_close_day: (patch.statementCloseDay as number | null) ?? null,
      payment_due_day: (patch.paymentDueDay as number | null) ?? null,
      due_date_relationship: (patch.dueDateRelationship as FakeAccount["due_date_relationship"]) ?? null,
    };
    accounts.set(id, row);
    return { ...row };
  }),
  updateAccount: vi.fn(
    async (_client: unknown, userId: string, accountId: string, patch: Record<string, unknown>) => {
      const row = accounts.get(accountId);
      if (!row || row.user_id !== userId) throw new Error("not found");
      if (patch.name !== undefined) row.name = patch.name as string;
      if (patch.institution !== undefined) row.institution = patch.institution as string | null;
      if (patch.last4 !== undefined) row.last4 = patch.last4 as string | null;
      if (patch.cardNetwork !== undefined) row.card_network = patch.cardNetwork as string | null;
      if (patch.statementCloseDay !== undefined) row.statement_close_day = patch.statementCloseDay as number | null;
      if (patch.paymentDueDay !== undefined) row.payment_due_day = patch.paymentDueDay as number | null;
      if (patch.dueDateRelationship !== undefined) row.due_date_relationship = patch.dueDateRelationship as FakeAccount["due_date_relationship"];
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
  correctAccountBalance: vi.fn(async (_client: unknown, userId: string, accountId: string, balance: number) => {
    const row = accounts.get(accountId);
    if (!row || row.user_id !== userId) throw new Error("account_not_found");
    if (!["bank", "cash"].includes(row.type)) throw new Error("account_type_not_eligible — balance correction is only valid for bank and cash accounts");
    row.balance_minor = balance;
    return { ...row };
  }),
  updateCreditUsed: vi.fn(async (_client: unknown, userId: string, accountId: string, amount: number) => {
    const row = accounts.get(accountId);
    if (!row || row.user_id !== userId) throw pgError("account_not_found");
    if (row.type !== "credit_card") throw new Error("account_type_not_eligible");
    row.credit_used_minor = amount;
    return { ...row };
  }),
  updateInvestmentMarketValue: vi.fn(async (_client: unknown, userId: string, accountId: string, amount: number) => {
    const row = accounts.get(accountId);
    if (!row || row.user_id !== userId) throw pgError("account_not_found");
    if (row.type !== "investment") throw new Error("account_type_not_eligible");
    row.market_value_minor = amount;
    return { ...row };
  }),
}));

const {
  createAccount, updateAccount, archiveAccount, correctAccountBalance,
  updateCreditUsed, updateInvestmentMarketValue,
} = await import("./accounts.js");
/** The mocked infra function itself, so specific tests can override its default implementation with a one-time rejection. */
const {
  createAccount: createAccountInfra,
  updateAccount: updateAccountInfra,
  correctAccountBalance: correctAccountBalanceInfra,
  updateCreditUsed: updateCreditUsedInfra,
  updateInvestmentMarketValue: updateInvestmentMarketValueInfra,
} = await import("@spencare/domain-infra");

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
      cardNetwork: "visa",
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

// ── createAccount — B2 regression guard: institution/last4 are mandatory
// for bank and credit_card accounts at the command layer itself, independent
// of any client-side form resolver. A client (or a direct API call) that
// omits these fields must be rejected here, not merely in the UI.
describe("createAccount — institution/last4 re-validated server-side (B2 regression guard)", () => {
  it("rejects a bank account missing institution, without ever reaching the database", async () => {
    const result = await createAccount.execute(makeCtx(), {
      type: "bank",
      name: "HDFC Bank",
      currency: "INR",
      balanceMinor: 500000,
      last4: "8584",
    } as never);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("validation_error");
    expect(accounts.size).toBe(0);
  });

  it("rejects a bank account missing last4, without ever reaching the database", async () => {
    const result = await createAccount.execute(makeCtx(), {
      type: "bank",
      name: "HDFC Bank",
      currency: "INR",
      balanceMinor: 500000,
      institution: "HDFC Bank",
    } as never);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("validation_error");
    expect(accounts.size).toBe(0);
  });

  it("rejects a credit card account missing institution, without ever reaching the database", async () => {
    const result = await createAccount.execute(makeCtx(), {
      type: "credit_card",
      name: "ICICI Card",
      currency: "INR",
      creditLimitMinor: 10_00000,
      creditUsedMinor: 2_00000,
      last4: "2168",
    } as never);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("validation_error");
    expect(accounts.size).toBe(0);
  });

  it("rejects a credit card account missing last4, without ever reaching the database", async () => {
    const result = await createAccount.execute(makeCtx(), {
      type: "credit_card",
      name: "ICICI Card",
      currency: "INR",
      creditLimitMinor: 10_00000,
      creditUsedMinor: 2_00000,
      institution: "ICICI Bank",
    } as never);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("validation_error");
    expect(accounts.size).toBe(0);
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
      cardNetwork: "visa",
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

// ── updateAccount — invalid_account_identity trigger rejection mapped to a
// specific, actionable error, instead of the generic "Couldn't save your
// changes. Try again." that previously swallowed it indistinguishably from
// a transient failure. The trigger itself (enforce_account_identity_contract,
// migration 20261226000001) is not touched or re-tested here -- it already
// has its own pgTAP coverage; this exercises only the application-layer
// mapping of that one specific rejection.
describe("updateAccount — invalid_account_identity trigger rejection (specific, actionable error)", () => {
  it("(a) clearing an already-valid bank identity gets the specific 'can't be cleared' message, not the generic fallback", async () => {
    const created = await createAccount.execute(makeCtx(), {
      type: "bank",
      name: "HDFC Bank",
      currency: "INR",
      balanceMinor: 500000,
      institution: "HDFC Bank",
      last4: "8584",
    });
    if (!created.ok) throw new Error("setup failed");

    vi.mocked(updateAccountInfra).mockRejectedValueOnce(pgError("invalid_account_identity"));
    const result = await updateAccount.execute(makeCtx(), {
      accountId: created.value.id,
      institution: null,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("invalid_account_identity");
      expect(result.error.message).toBe(
        "This account already has an institution and number ending saved — they can't be cleared, only changed. Enter a valid institution and 4-digit number to update them.",
      );
      // Never leaks raw SQL, SQLSTATE, or internal details to the user-facing message.
      expect(result.error.message).not.toMatch(/P0001|SQLSTATE|raise exception|postgres/i);
    }
  });

  it("(a) the same rejection on a credit card uses card-specific wording", async () => {
    const created = await createAccount.execute(makeCtx(), {
      type: "credit_card",
      name: "ICICI Card",
      currency: "INR",
      creditLimitMinor: 10_00000,
      creditUsedMinor: 0,
      institution: "ICICI Bank",
      last4: "2168",
      cardNetwork: "visa",
    });
    if (!created.ok) throw new Error("setup failed");

    vi.mocked(updateAccountInfra).mockRejectedValueOnce(pgError("invalid_account_identity"));
    const result = await updateAccount.execute(makeCtx(), {
      accountId: created.value.id,
      last4: null,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("invalid_account_identity");
      expect(result.error.message).toBe(
        "This card already has an institution and number ending saved — they can't be cleared, only changed. Enter a valid institution and 4-digit number to update them.",
      );
    }
  });

  it("(b) a malformed last4 overwrite still gets the existing, unchanged format-validation error, never reaching the database", async () => {
    const created = await createAccount.execute(makeCtx(), {
      type: "bank",
      name: "HDFC Bank",
      currency: "INR",
      balanceMinor: 500000,
      institution: "HDFC Bank",
      last4: "8584",
    });
    if (!created.ok) throw new Error("setup failed");

    const callsBefore = vi.mocked(updateAccountInfra).mock.calls.length;
    const result = await updateAccount.execute(makeCtx(), {
      accountId: created.value.id,
      last4: "12ab",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("validation_error");
      expect(result.error.message).toBe("Enter exactly 4 digits (numbers only, no spaces).");
    }
    expect(vi.mocked(updateAccountInfra).mock.calls.length).toBe(callsBefore);
  });

  it("(c) an unrelated DB failure still gets the existing generic fallback message, unchanged", async () => {
    const created = await createAccount.execute(makeCtx(), {
      type: "bank",
      name: "HDFC Bank",
      currency: "INR",
      balanceMinor: 500000,
      institution: "HDFC Bank",
      last4: "8584",
    });
    if (!created.ok) throw new Error("setup failed");

    vi.mocked(updateAccountInfra).mockRejectedValueOnce(pgError("connection terminated unexpectedly"));
    const result = await updateAccount.execute(makeCtx(), {
      accountId: created.value.id,
      name: "HDFC Savings",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("update_failed");
      expect(result.error.message).toBe("Couldn't save your changes. Try again.");
    }
  });

  it("(d) a normal valid-to-valid identity change still succeeds -- the happy path is unaffected", async () => {
    const created = await createAccount.execute(makeCtx(), {
      type: "bank",
      name: "HDFC Bank",
      currency: "INR",
      balanceMinor: 500000,
      institution: "HDFC Bank",
      last4: "8584",
    });
    if (!created.ok) throw new Error("setup failed");

    const result = await updateAccount.execute(makeCtx(), {
      accountId: created.value.id,
      institution: "ICICI Bank",
      last4: "1111",
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.institution).toBe("ICICI Bank");
      expect(result.value.last4).toBe("1111");
    }
  });
});

// ── updateAccount — legacy (grandfathered) null-identity records ──────────
// These accounts can no longer be produced through createAccount.execute
// (B2 restoration makes institution/last4 mandatory at creation), so each
// test seeds the fake `accounts` map directly, mirroring the ~25 real
// legacy rows the 20261226000001 migration's trigger comment documents as
// grandfathered with NULL institution/last4.
describe("updateAccount — legacy null-identity records (grandfathered)", () => {
  const LEGACY_BANK_ID = "legacy-bank-1";

  beforeEach(() => {
    accounts.set(LEGACY_BANK_ID, {
      id: LEGACY_BANK_ID, user_id: "user-a", type: "bank", name: "Old Bank Account", currency: "INR",
      balance_minor: 300000, credit_limit_minor: null, credit_used_minor: null,
      market_value_minor: null, is_archived: false,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      institution: null, card_network: null, last4: null,
      statement_close_day: null, payment_due_day: null, due_date_relationship: null,
    });
  });

  it("can be read without error", async () => {
    const row = await updateAccount.execute(makeCtx(), { accountId: LEGACY_BANK_ID, name: "Old Bank Account" });
    expect(row.ok).toBe(true);
  });

  it("an unrelated rename on a legacy null-identity record succeeds and never fabricates an identity", async () => {
    const result = await updateAccount.execute(makeCtx(), {
      accountId: LEGACY_BANK_ID,
      name: "Main Account",
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.name).toBe("Main Account");
      expect(result.value.institution).toBeNull();
      expect(result.value.last4).toBeNull();
    }
  });

  it("explicit valid completion of a legacy record's identity succeeds", async () => {
    const result = await updateAccount.execute(makeCtx(), {
      accountId: LEGACY_BANK_ID,
      institution: "HDFC Bank",
      last4: "8584",
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.institution).toBe("HDFC Bank");
      expect(result.value.last4).toBe("8584");
    }
  });

  it("explicit invalid completion (malformed last4) of a legacy record is rejected before touching the database", async () => {
    const result = await updateAccount.execute(makeCtx(), {
      accountId: LEGACY_BANK_ID,
      institution: "HDFC Bank",
      last4: "123",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("validation_error");
    expect(accounts.get(LEGACY_BANK_ID)!.last4).toBeNull(); // untouched
  });

  it("explicit invalid completion (empty institution) of a legacy record is rejected before touching the database", async () => {
    const result = await updateAccount.execute(makeCtx(), {
      accountId: LEGACY_BANK_ID,
      institution: "",
      last4: "8584",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("validation_error");
    expect(accounts.get(LEGACY_BANK_ID)!.institution).toBeNull(); // untouched
  });
});

// ── createAccount — cash/investment accounts never require institution/last4
// Integration-compatibility check: these types have no institution/last4
// columns per migration 20261225000002's own comment ("account types that
// have no issuing institution (cash, investment, epfo)") and must keep
// succeeding without those fields, exactly as before the B2 restoration.
describe("createAccount — cash and investment accounts never require institution/last4", () => {
  it("creates a valid cash account without institution or last4", async () => {
    const result = await createAccount.execute(makeCtx(), {
      type: "cash",
      name: "Wallet",
      currency: "INR",
      balanceMinor: 1000,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.institution).toBeNull();
      expect(result.value.last4).toBeNull();
    }
  });

  it("creates a valid investment account without institution or last4", async () => {
    const result = await createAccount.execute(makeCtx(), {
      type: "investment",
      name: "Zerodha",
      currency: "INR",
      marketValueMinor: 500000,
    } as never);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.institution).toBeNull();
      expect(result.value.last4).toBeNull();
    }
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
      institution: "HDFC Bank", card_network: null, last4: "8584",
      statement_close_day: null, payment_due_day: null, due_date_relationship: null,
    });
    accounts.set(CASH_ID, {
      id: CASH_ID, user_id: "user-a", type: "cash", name: "Cash", currency: "INR",
      balance_minor: 100000, credit_limit_minor: null, credit_used_minor: null,
      market_value_minor: null, is_archived: false,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      institution: null, card_network: null, last4: null,
      statement_close_day: null, payment_due_day: null, due_date_relationship: null,
    });
    accounts.set(EPFO_ID, {
      id: EPFO_ID, user_id: "user-a", type: "epfo", name: "EPFO", currency: "INR",
      balance_minor: 0, credit_limit_minor: null, credit_used_minor: null,
      market_value_minor: null, is_archived: false,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      institution: null, card_network: null, last4: null,
      statement_close_day: null, payment_due_day: null, due_date_relationship: null,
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

// These tests verify command validation, patch forwarding and result handling.
// The in-memory infra fake deliberately does not recreate SQL constraints,
// triggers, grants or RLS; those need the database specialist's real-role tests.
const CARD_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

function seedEditableAccount(overrides: Partial<AccountRow> = {}): AccountRow {
  const row: AccountRow = {
    id: CARD_ID, user_id: "user-a", type: "credit_card", name: "Legacy card",
    currency: "INR", balance_minor: 0, credit_limit_minor: 5_000_000,
    credit_used_minor: 120_000, market_value_minor: null, is_archived: false,
    created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
    statement_close_day: null, payment_due_day: null, due_date_relationship: null,
    institution: null, last4: null, card_network: null,
    ...overrides,
  };
  accounts.set(row.id, { ...row });
  return row;
}

const INDEPENDENT_METADATA = [
  { title: "name", patch: { name: "Travel card" }, changes: { name: "Travel card" } },
  { title: "institution only", patch: { institution: "  Example Bank  " }, changes: { institution: "Example Bank" } },
  { title: "last4 only, with leading zeroes", patch: { last4: "0034" }, changes: { last4: "0034" } },
  { title: "network only", patch: { cardNetwork: "rupay" }, changes: { card_network: "rupay" } },
  { title: "statement day only", patch: { statementCloseDay: 32 }, changes: { statement_close_day: 32 } },
  { title: "payment day only", patch: { paymentDueDay: 32 }, changes: { payment_due_day: 32 } },
] satisfies Array<{ title: string; patch: UpdateAccountInput; changes: Partial<AccountRow> }>;

describe("updateAccount — credit-card save compatibility", () => {
  const shapes: Array<{ title: string; row: Partial<AccountRow> }> = [
    { title: "legacy all-NULL", row: {} },
    { title: "legacy issuer-only", row: { institution: "Example Bank" } },
    { title: "legacy number-only", row: { last4: "0012" } },
    {
      title: "complete",
      row: {
        institution: "Example Bank", last4: "1234", card_network: "visa",
        statement_close_day: 12, payment_due_day: 28, due_date_relationship: "following_month",
      },
    },
    {
      title: "shared-facility member",
      row: {
        institution: "Example Bank", last4: "5678", credit_limit_minor: null,
        credit_relationship_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      },
    },
  ];

  for (const shape of shapes) {
    describe(shape.title, () => {
      it.each(INDEPENDENT_METADATA)("changes $title without requiring unrelated identity or billing fields", async ({ patch, changes }) => {
        const before = seedEditableAccount(shape.row);
        const ctx = makeCtx();
        const result = await updateAccount.execute(ctx, { accountId: before.id, ...patch });

        expect(result).toEqual({ ok: true, value: { ...before, ...changes } });
        expect(accounts.get(before.id)).toEqual({ ...before, ...changes });
        expect(updateAccountInfra).toHaveBeenCalledTimes(1);
        expect(updateAccountInfra).toHaveBeenCalledWith(
          ctx.supabase, ctx.userId, before.id,
          { ...patch, ...(patch.institution !== undefined ? { institution: patch.institution.trim() } : {}) },
        );
        expect(correctAccountBalanceInfra).not.toHaveBeenCalled();
        expect(updateCreditUsedInfra).not.toHaveBeenCalled();
        expect(updateInvestmentMarketValueInfra).not.toHaveBeenCalled();
      });

      it("preserves every omitted field on an empty patch and repeated assignment", async () => {
        const before = seedEditableAccount(shape.row);
        expect(await updateAccount.execute(makeCtx(), { accountId: before.id })).toEqual({ ok: true, value: before });
        for (let i = 0; i < 2; i++) {
          expect(await updateAccount.execute(makeCtx(), { accountId: before.id, name: before.name })).toEqual({
            ok: true, value: before,
          });
        }
        expect(accounts.get(before.id)).toEqual(before);
        // Repeatable assignment, not a deduplicated command: all three reach infra.
        expect(updateAccountInfra).toHaveBeenCalledTimes(3);
      });
    });
  }

  it("edits a newly created card with all metadata together without changing money or ownership", async () => {
    const ctx = makeCtx();
    const created = await createAccount.execute(ctx, {
      type: "credit_card", name: "New card", currency: "INR",
      creditLimitMinor: 5_000_000, creditUsedMinor: 50_000,
      institution: "Example Bank", last4: "0001", cardNetwork: "visa",
    });
    if (!created.ok) throw new Error("setup failed");
    const patch: Required<UpdateAccountInput> = {
      name: "Renamed card", institution: "Other Bank", last4: "0099", cardNetwork: "mastercard",
      statementCloseDay: 10, paymentDueDay: 28, dueDateRelationship: "same_month",
    };
    const result = await updateAccount.execute(ctx, { accountId: created.value.id, ...patch });
    expect(result).toEqual({
      ok: true,
      value: {
        ...created.value, name: "Renamed card", institution: "Other Bank", last4: "0099",
        card_network: "mastercard", statement_close_day: 10, payment_due_day: 28,
        due_date_relationship: "same_month",
      },
    });
    expect(updateAccountInfra).toHaveBeenLastCalledWith(ctx.supabase, ctx.userId, created.value.id, patch);
  });

  it.each([
    { title: "institution", patch: { institution: null }, changes: { institution: null } },
    { title: "last4", patch: { last4: null }, changes: { last4: null } },
    { title: "network", patch: { cardNetwork: null }, changes: { card_network: null } },
    { title: "statement day", patch: { statementCloseDay: null }, changes: { statement_close_day: null } },
    { title: "payment day", patch: { paymentDueDay: null }, changes: { payment_due_day: null } },
    { title: "relationship", patch: { dueDateRelationship: null }, changes: { due_date_relationship: null } },
  ] satisfies Array<{ title: string; patch: UpdateAccountInput; changes: Partial<AccountRow> }>)(
    "forwards explicit NULL $title on an incomplete legacy identity, without clearing omitted fields",
    async ({ patch, changes }) => {
      const before = seedEditableAccount({
        institution: "Example Bank", card_network: "visa",
        statement_close_day: 10, payment_due_day: 28, due_date_relationship: "following_month",
      });
      const ctx = makeCtx();
      expect(await updateAccount.execute(ctx, { accountId: before.id, ...patch })).toEqual({
        ok: true, value: { ...before, ...changes },
      });
      expect(updateAccountInfra).toHaveBeenCalledTimes(1);
      expect(updateAccountInfra).toHaveBeenCalledWith(ctx.supabase, ctx.userId, before.id, patch);
    },
  );

  it.each(["visa", "mastercard", "amex", "discover", "diners", "jcb", "unionpay", "rupay",
    "interac", "eftpos", "cartes_bancaires", "elo", "nets", "other", null] as const)(
    "accepts network %s independently of legacy identity completeness", async (cardNetwork) => {
      const before = seedEditableAccount();
      const result = await updateAccount.execute(makeCtx(), { accountId: before.id, cardNetwork });
      expect(result).toEqual({ ok: true, value: { ...before, card_network: cardNetwork } });
    },
  );

  it("merges an independently supplied relationship with existing billing days", async () => {
    const before = seedEditableAccount({
      statement_close_day: 10, payment_due_day: 28, due_date_relationship: "following_month",
    });
    expect(await updateAccount.execute(makeCtx(), { accountId: before.id, dueDateRelationship: "same_month" })).toEqual({
      ok: true, value: { ...before, due_date_relationship: "same_month" },
    });
  });

  it.each([
    { statement_close_day: null, payment_due_day: null },
    { statement_close_day: 10, payment_due_day: null },
    { statement_close_day: null, payment_due_day: 28 },
  ])("normalizes an explicitly supplied relationship to NULL with incomplete days: %j", async (days) => {
    const before = seedEditableAccount(days);
    const ctx = makeCtx();
    expect(await updateAccount.execute(ctx, { accountId: before.id, dueDateRelationship: "following_month" })).toEqual({
      ok: true, value: before,
    });
    expect(updateAccountInfra).toHaveBeenCalledTimes(1);
    expect(updateAccountInfra).toHaveBeenCalledWith(
      ctx.supabase, ctx.userId, before.id, { dueDateRelationship: null },
    );
  });

  it.each([
    { statementCloseDay: 28 },
    { paymentDueDay: 10 },
    { statementCloseDay: 28, paymentDueDay: 32 },
  ])("rejects an impossible merged same-month schedule: %j", async (patch) => {
    const before = seedEditableAccount({
      statement_close_day: 10, payment_due_day: 28, due_date_relationship: "same_month",
    });
    expect(await updateAccount.execute(makeCtx(), { accountId: before.id, ...patch })).toEqual({
      ok: false,
      error: {
        code: "validation_error",
        message: "These days cannot produce a payment date after statement close in every month. Choose following month.",
      },
    });
    expect(updateAccountInfra).not.toHaveBeenCalled();
    expect(accounts.get(before.id)).toEqual(before);
  });

  it.each([
    { name: "" }, { name: " ".repeat(3) }, { name: "x".repeat(81) },
    { institution: "" }, { institution: "x".repeat(101) },
    { last4: "123" }, { last4: "１２３４" }, { last4: "12ab" },
    { cardNetwork: "maestro" }, { cardNetwork: "" }, { cardNetwork: "<script>" },
    { statementCloseDay: 0 }, { statementCloseDay: 33 }, { statementCloseDay: 1.5 },
    { paymentDueDay: 0 }, { paymentDueDay: 33 }, { dueDateRelationship: "weekly" },
  ])("rejects malformed metadata before writing: %j", async (patch) => {
    const before = seedEditableAccount();
    const result = await updateAccount.execute(makeCtx(), { accountId: before.id, ...patch } as never);
    expect(result).toMatchObject({ ok: false, error: { code: "validation_error" } });
    expect(updateAccountInfra).not.toHaveBeenCalled();
    expect(accounts.get(before.id)).toEqual(before);
  });

  it.each([
    { patch: { name: "Taken" }, code: "update_failed" },
    { patch: { cardNetwork: "visa" }, code: "update_failed" },
    { patch: { institution: "Other Bank" }, code: "not_found" },
    { patch: { statementCloseDay: 10 }, code: "not_found" },
  ] satisfies Array<{ patch: UpdateAccountInput; code: string }>)(
    "refuses an actual non-owner command attempt: $patch", async ({ patch, code }) => {
      const before = seedEditableAccount();
      const result = await updateAccount.execute(makeCtx("user-b"), { accountId: before.id, ...patch });
      expect(result).toMatchObject({ ok: false, error: { code } });
      expect(accounts.get(before.id)).toEqual(before);
      // This tests application scoping against the established infra fake, not live RLS.
      if (code === "not_found") expect(updateAccountInfra).not.toHaveBeenCalled();
      else expect(updateAccountInfra).toHaveBeenCalledWith(expect.anything(), "user-b", before.id, patch);
    },
  );

  it("keeps a plain-object permission failure curated and leaves the row unchanged", async () => {
    const before = seedEditableAccount();
    vi.mocked(updateAccountInfra).mockRejectedValueOnce({
      code: "42501", message: "permission denied: private account text",
      details: "private row details", hint: "private hint",
    });
    const result = await updateAccount.execute(makeCtx(), { accountId: before.id, cardNetwork: "visa" });
    expect(result).toEqual({
      ok: false, error: { code: "update_failed", message: "Couldn't save your changes. Try again." },
    });
    expect(accounts.get(before.id)).toEqual(before);
  });
});

describe("account edit — financial command boundaries", () => {
  it("strips money, ownership and fundamental fields from a metadata patch", async () => {
    const before = seedEditableAccount();
    const ctx = makeCtx();
    const result = await updateAccount.execute(ctx, {
      accountId: before.id, name: "Safe rename",
      balanceMinor: 1, creditUsedMinor: 2, creditLimitMinor: 3, marketValueMinor: 4,
      balance_minor: 1, credit_used_minor: 2, credit_limit_minor: 3, market_value_minor: 4,
      userId: "user-b", user_id: "user-b", type: "cash", currency: "USD", is_archived: true,
    } as never);
    expect(result).toEqual({ ok: true, value: { ...before, name: "Safe rename" } });
    expect(updateAccountInfra).toHaveBeenCalledTimes(1);
    expect(updateAccountInfra).toHaveBeenCalledWith(
      ctx.supabase, ctx.userId, before.id, { name: "Safe rename" },
    );
    expect(correctAccountBalanceInfra).not.toHaveBeenCalled();
    expect(updateCreditUsedInfra).not.toHaveBeenCalled();
    expect(updateInvestmentMarketValueInfra).not.toHaveBeenCalled();
  });

  it.each([0, 50_000, 250_050, 1_000_000_000_000])(
    "sends integer outstanding %s only through the dedicated caller-scoped correction", async (creditUsedMinor) => {
      const before = seedEditableAccount();
      const ctx = makeCtx();
      expect(await updateCreditUsed.execute(ctx, { accountId: before.id, creditUsedMinor })).toEqual({
        ok: true, value: { ...before, credit_used_minor: creditUsedMinor },
      });
      expect(Number.isInteger(accounts.get(before.id)!.credit_used_minor)).toBe(true);
      expect(updateCreditUsedInfra).toHaveBeenCalledTimes(1);
      expect(updateCreditUsedInfra).toHaveBeenCalledWith(ctx.supabase, ctx.userId, before.id, creditUsedMinor);
      expect(updateAccountInfra).not.toHaveBeenCalled();
    },
  );

  it.each([-1, 0.5, 1_000_000_000_001, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects invalid outstanding %s before reaching its RPC", async (creditUsedMinor) => {
      const before = seedEditableAccount();
      expect(await updateCreditUsed.execute(makeCtx(), { accountId: before.id, creditUsedMinor })).toMatchObject({
        ok: false, error: { code: "validation_error" },
      });
      expect(updateCreditUsedInfra).not.toHaveBeenCalled();
      expect(accounts.get(before.id)).toEqual(before);
    },
  );

  it("rejects an invalid correction account id before reaching its RPC", async () => {
    expect(await updateCreditUsed.execute(makeCtx(), { accountId: "not-a-uuid", creditUsedMinor: 0 })).toMatchObject({
      ok: false, error: { code: "validation_error" },
    });
    expect(updateCreditUsedInfra).not.toHaveBeenCalled();
  });

  it("does not let a non-owner change outstanding through the correction command", async () => {
    const before = seedEditableAccount();
    expect(await updateCreditUsed.execute(makeCtx("user-b"), { accountId: before.id, creditUsedMinor: 0 })).toEqual({
      ok: false, error: { code: "update_failed", message: "Couldn't save your changes. Try again." },
    });
    expect(updateCreditUsedInfra).toHaveBeenCalledWith(expect.anything(), "user-b", before.id, 0);
    expect(accounts.get(before.id)).toEqual(before);
  });

  it("routes a market-value correction only through its dedicated repository function", async () => {
    const before = seedEditableAccount({
      type: "investment", credit_limit_minor: null, credit_used_minor: null, market_value_minor: 100_000,
    });
    const ctx = makeCtx();
    expect(await updateInvestmentMarketValue.execute(ctx, { accountId: before.id, marketValueMinor: 50_000 })).toEqual({
      ok: true, value: { ...before, market_value_minor: 50_000 },
    });
    expect(updateInvestmentMarketValueInfra).toHaveBeenCalledTimes(1);
    expect(updateInvestmentMarketValueInfra).toHaveBeenCalledWith(ctx.supabase, ctx.userId, before.id, 50_000);
    expect(updateAccountInfra).not.toHaveBeenCalled();
  });

  it.each(["institution", "last4", "cardNetwork"] as const)(
    "still requires %s for a new credit card, unlike legacy edits", async (field) => {
      const input: Record<string, unknown> = {
        type: "credit_card", name: "New card", currency: "INR",
        creditLimitMinor: 100_000, creditUsedMinor: 0,
        institution: "Example Bank", last4: "0001", cardNetwork: "visa",
      };
      delete input[field];
      expect(await createAccount.execute(makeCtx(), input as never)).toMatchObject({
        ok: false, error: { code: "validation_error" },
      });
      expect(createAccountInfra).not.toHaveBeenCalled();
    },
  );
});
