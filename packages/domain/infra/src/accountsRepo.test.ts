import { describe, expect, it, vi } from "vitest";
import {
  createAccount, getAccount, updateAccount, correctAccountBalance,
  updateCreditUsed, updateStandaloneCreditLimit, updateInvestmentMarketValue,
  type AccountRow, type UpdateAccountPatch,
} from "./accountsRepo.js";
import type { TypedSupabaseClient } from "./supabaseClients.js";

const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ACCOUNT_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ROW: AccountRow = {
  id: ACCOUNT_ID, user_id: USER_ID, type: "credit_card", name: "Example card", currency: "INR",
  balance_minor: 0, credit_limit_minor: 5_000_000, credit_used_minor: 50_000,
  market_value_minor: null, is_archived: false,
  created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
  institution: null, last4: null, card_network: null,
  statement_close_day: null, payment_due_day: null, due_date_relationship: null,
};

// Inject the query surface; do not mock Supabase modules or claim live RLS coverage.
function makeClient(response: { data: unknown; error: unknown } = { data: ROW, error: null }) {
  const chain = {
    eq: vi.fn(),
    select: vi.fn(),
    single: vi.fn(async () => response),
    maybeSingle: vi.fn(async () => response),
  };
  chain.eq.mockReturnValue(chain);
  chain.select.mockReturnValue(chain);
  const update = vi.fn<(values: Record<string, unknown>) => typeof chain>().mockReturnValue(chain);
  const insert = vi.fn<(values: Record<string, unknown>) => typeof chain>().mockReturnValue(chain);
  const from = vi.fn().mockReturnValue({ ...chain, update, insert });
  const rpc = vi.fn(async (_name: string, _params: Record<string, unknown>) => response);
  return { client: { from, rpc } as unknown as TypedSupabaseClient, from, rpc, update, insert, ...chain };
}

const EVERY_FIELD: Required<UpdateAccountPatch> = {
  name: "Travel card", statementCloseDay: 10, paymentDueDay: 28,
  dueDateRelationship: "same_month", institution: "Example Bank", last4: "0034", cardNetwork: "visa",
};
const SQL_PATCH = {
  name: "Travel card", statement_close_day: 10, payment_due_day: 28,
  due_date_relationship: "same_month", institution: "Example Bank", last4: "0034", card_network: "visa",
};

describe("accountsRepo metadata updates", () => {
  it("writes exactly the metadata columns in one owner-scoped UPDATE", async () => {
    const mock = makeClient();
    expect(await updateAccount(mock.client, USER_ID, ACCOUNT_ID, EVERY_FIELD)).toBe(ROW);
    expect(mock.from.mock.calls).toEqual([["accounts"]]);
    expect(mock.update.mock.calls).toEqual([[SQL_PATCH]]);
    expect(mock.eq.mock.calls).toEqual([["id", ACCOUNT_ID], ["user_id", USER_ID]]);
    expect(mock.select).toHaveBeenCalledTimes(1);
    const columns = mock.select.mock.calls[0]![0] as string;
    for (const column of ["id", "user_id", "institution", "last4", "card_network"]) {
      expect(columns.split(", ")).toContain(column);
    }
    expect(mock.single).toHaveBeenCalledTimes(1);
    expect(mock.insert).not.toHaveBeenCalled();
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["name", { name: "Only rename" }, { name: "Only rename" }],
    ["institution", { institution: "Other Bank" }, { institution: "Other Bank" }],
    ["last4", { last4: "0001" }, { last4: "0001" }],
    ["network", { cardNetwork: "rupay" }, { card_network: "rupay" }],
    ["statement day", { statementCloseDay: 32 }, { statement_close_day: 32 }],
    ["payment day", { paymentDueDay: 32 }, { payment_due_day: 32 }],
    ["relationship", { dueDateRelationship: "following_month" }, { due_date_relationship: "following_month" }],
  ] satisfies Array<[string, UpdateAccountPatch, Record<string, unknown>]>)(
    "omits every unrelated column when only %s is supplied", async (_title, patch, expected) => {
      const mock = makeClient();
      await updateAccount(mock.client, USER_ID, ACCOUNT_ID, patch);
      expect(mock.update.mock.calls).toEqual([[expected]]);
      expect(mock.eq.mock.calls).toEqual([["id", ACCOUNT_ID], ["user_id", USER_ID]]);
    },
  );

  it.each([
    ["institution", { institution: null }, { institution: null }],
    ["last4", { last4: null }, { last4: null }],
    ["network", { cardNetwork: null }, { card_network: null }],
    ["statement day", { statementCloseDay: null }, { statement_close_day: null }],
    ["payment day", { paymentDueDay: null }, { payment_due_day: null }],
    ["relationship", { dueDateRelationship: null }, { due_date_relationship: null }],
  ] satisfies Array<[string, UpdateAccountPatch, Record<string, unknown>]>)(
    "preserves explicit NULL for %s instead of dropping it", async (_title, patch, expected) => {
      const mock = makeClient();
      await updateAccount(mock.client, USER_ID, ACCOUNT_ID, patch);
      expect(mock.update.mock.calls).toEqual([[expected]]);
    },
  );

  it.each([
    {},
    {
      name: undefined, institution: undefined, last4: undefined, cardNetwork: undefined,
      statementCloseDay: undefined, paymentDueDay: undefined, dueDateRelationship: undefined,
    },
  ])("does not turn omitted/undefined values into NULL: %j", async (patch) => {
    const mock = makeClient();
    await updateAccount(mock.client, USER_ID, ACCOUNT_ID, patch);
    expect(mock.update.mock.calls).toEqual([[{}]]);
  });

  it("does not forward unexpected financial, identity-of-owner, type or currency keys", async () => {
    const mock = makeClient();
    await updateAccount(mock.client, USER_ID, ACCOUNT_ID, {
      ...EVERY_FIELD, balanceMinor: 1, creditLimitMinor: 2, creditUsedMinor: 3, marketValueMinor: 4,
      balance_minor: 1, credit_limit_minor: 2, credit_used_minor: 3, market_value_minor: 4,
      id: "other-account", user_id: "other-user", type: "cash", currency: "USD",
      is_archived: true, deleted_at: "2027-01-01T00:00:00Z",
    } as UpdateAccountPatch);
    expect(mock.update.mock.calls).toEqual([[SQL_PATCH]]);
    expect(mock.eq.mock.calls).toEqual([["id", ACCOUNT_ID], ["user_id", USER_ID]]);
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it.each([
    { code: "42501", message: "permission denied", details: null, hint: null },
    { code: "PGRST116", message: "zero rows", details: null, hint: null },
  ])("propagates $code for command-level curation, without retry or RPC fallback", async (error) => {
    const mock = makeClient({ data: null, error });
    await expect(updateAccount(mock.client, USER_ID, ACCOUNT_ID, { cardNetwork: "visa" })).rejects.toBe(error);
    expect(mock.update).toHaveBeenCalledTimes(1);
    expect(mock.eq.mock.calls).toEqual([["id", ACCOUNT_ID], ["user_id", USER_ID]]);
    expect(mock.rpc).not.toHaveBeenCalled();
  });
});

describe("accountsRepo identity lookup and creation", () => {
  it("scopes the lookup used by command validation to both account and user", async () => {
    const mock = makeClient();
    expect(await getAccount(mock.client, USER_ID, ACCOUNT_ID)).toBe(ROW);
    expect(mock.from.mock.calls).toEqual([["accounts"]]);
    expect(mock.eq.mock.calls).toEqual([["id", ACCOUNT_ID], ["user_id", USER_ID]]);
    expect(mock.maybeSingle).toHaveBeenCalledTimes(1);
    expect(mock.update).not.toHaveBeenCalled();
  });

  it("returns NULL when the scoped lookup has no row", async () => {
    const mock = makeClient({ data: null, error: null });
    expect(await getAccount(mock.client, USER_ID, ACCOUNT_ID)).toBeNull();
    expect(mock.eq.mock.calls).toEqual([["id", ACCOUNT_ID], ["user_id", USER_ID]]);
  });

  it("propagates lookup errors, rather than treating failed reads as absent rows", async () => {
    const error = { code: "08006", message: "connection failure" };
    const mock = makeClient({ data: null, error });
    await expect(getAccount(mock.client, USER_ID, ACCOUNT_ID)).rejects.toBe(error);
  });

  it("stores a newly created card's network, suffix and integer minor units under the supplied owner", async () => {
    const mock = makeClient();
    await createAccount(mock.client, USER_ID, {
      type: "credit_card", name: "New card", currency: "INR",
      creditLimitMinor: 5_000_000, creditUsedMinor: 50_000,
      institution: "Example Bank", last4: "0034", cardNetwork: "visa",
    });
    expect(mock.insert.mock.calls).toEqual([[
      {
        user_id: USER_ID, type: "credit_card", name: "New card", currency: "INR",
        balance_minor: 0, credit_limit_minor: 5_000_000, credit_used_minor: 50_000,
        market_value_minor: null, statement_close_day: null, payment_due_day: null,
        due_date_relationship: null, institution: "Example Bank", last4: "0034", card_network: "visa",
      },
    ]]);
    expect(Number.isInteger(mock.insert.mock.calls[0]![0].credit_used_minor)).toBe(true);
    expect(mock.update).not.toHaveBeenCalled();
  });
});

describe("accountsRepo financial corrections", () => {
  it.each([
    [correctAccountBalance, "correct_account_balance", "p_balance_minor"],
    [updateCreditUsed, "update_credit_used", "p_credit_used_minor"],
    [updateStandaloneCreditLimit, "update_standalone_credit_limit", "p_credit_limit_minor"],
    [updateInvestmentMarketValue, "update_investment_market_value", "p_market_value_minor"],
  ] as const)("uses %s's dedicated RPC, with owner, account and actor arguments", async (correct, rpcName, amountKey) => {
    const mock = makeClient();
    expect(await correct(mock.client, USER_ID, ACCOUNT_ID, 50_000)).toBe(ROW);
    expect(mock.rpc.mock.calls).toEqual([[
      rpcName, { p_user_id: USER_ID, p_account_id: ACCOUNT_ID, [amountKey]: 50_000, p_actor: "web" },
    ]]);
    expect(mock.from).not.toHaveBeenCalled();
    expect(mock.update).not.toHaveBeenCalled();
  });

  it("propagates a financial authorization rejection without retrying a direct UPDATE", async () => {
    const error = { code: "P0001", message: "not_authorized", details: null, hint: null };
    const mock = makeClient({ data: null, error });
    await expect(updateCreditUsed(mock.client, USER_ID, ACCOUNT_ID, 0)).rejects.toBe(error);
    expect(mock.rpc).toHaveBeenCalledTimes(1);
    expect(mock.from).not.toHaveBeenCalled();
  });
});
