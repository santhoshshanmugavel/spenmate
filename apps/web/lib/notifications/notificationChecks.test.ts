import { describe, expect, it, vi } from "vitest";

// Prompt 9 (Financial Identity Privacy) — QA cross-cutting regression.
//
// This file did not exist before this task: `notificationChecks.ts`'s
// production call sites (the ONLY place `accountName` is constructed for
// every balance/credit/CC-billing notification) had zero dedicated test
// coverage. Unit tests on `composeNotificationMessage()` alone cannot catch
// a regression here, because the composer never computes `accountName`
// itself -- it only echoes whatever string the caller hands it. The real
// risk is this file reverting to `formatAccountDisplayName` (which appends
// "•••• LAST4"). These tests run the actual `runNotificationChecks` entry
// point against account fixtures with `last4` set and assert the exact
// string handed to each downstream rule function is suffix-free.

const checkBudgetThreshold = vi.fn();
const checkBalanceThreshold = vi.fn();
const checkCreditUtilization = vi.fn();
const checkBillReminder = vi.fn();
const checkGoalPlanReminder = vi.fn();
const checkCommitmentReminder = vi.fn();
const checkPreparationReminder = vi.fn();
const checkCreditCardBillingReminder = vi.fn();
const checkPlanItemReminder = vi.fn();
const checkPlanBudgetRisk = vi.fn();
const checkPlanCompletion = vi.fn();
const checkVehicleReminder = vi.fn();

vi.mock("./eventRules", () => ({
  checkBudgetThreshold, checkBalanceThreshold, checkCreditUtilization, checkBillReminder,
  checkGoalPlanReminder, checkCommitmentReminder, checkPreparationReminder,
  checkCreditCardBillingReminder, checkPlanItemReminder, checkPlanBudgetRisk, checkPlanCompletion,
  checkVehicleReminder,
}));

const listAccounts = vi.fn();
const listBudgetsWithUsage = vi.fn().mockResolvedValue([]);
const listCategories = vi.fn().mockResolvedValue([]);
const listPlansWithSummaries = vi.fn().mockResolvedValue([]);
const getCreditCardBillingStatus = vi.fn().mockResolvedValue(null);
const requireCreditCardAccounting = vi.fn().mockReturnValue({
  cardDebtMinor: 120000,
  issuerCreditBalanceMinor: 0,
  cashAdvancePoolMinor: 0,
  availableCreditMinor: 380000,
  utilizationPercent: 24,
});

vi.mock("@spencare/domain-application", () => ({
  listAccounts, listBudgetsWithUsage, listCategories, listPlansWithSummaries,
  getCreditCardBillingStatus, requireCreditCardAccounting,
}));

const { runNotificationChecks } = await import("./notificationChecks.js");

/** Generic chainable Supabase query-builder stub: every method returns itself
 * and the object is directly awaitable (thenable), resolving to `data`. */
function builder(data: unknown) {
  const obj: Record<string, unknown> = {};
  for (const method of ["select", "eq", "in", "gte", "lte", "not", "is", "order", "limit"]) {
    obj[method] = () => obj;
  }
  const single = () => Promise.resolve({ data: Array.isArray(data) ? (data[0] ?? null) : data, error: null });
  obj.single = single;
  obj.maybeSingle = single;
  obj.then = (resolve: (v: { data: unknown; error: null }) => void) => resolve({ data, error: null });
  return obj;
}

function fakeSupabase() {
  return {
    auth: { admin: { listUsers: vi.fn().mockResolvedValue({ data: { users: [{ id: "user-1", email: "a@example.com" }] }, error: null }) } },
    from: (table: string) => {
      if (table === "profiles") return builder({ timezone: "Asia/Kolkata", preferred_currency: "INR" });
      return builder([]);
    },
  };
}

const bankWithSuffix = {
  id: "acc-bank-1",
  type: "bank" as const,
  name: "HDFC Savings Account",
  institution: "HDFC Bank",
  last4: "8584",

  card_network: null,
  balance_minor: 40000,
  currency: "INR",
};

const creditCardWithSuffix = {
  id: "acc-cc-1",
  type: "credit_card" as const,
  name: "IDFC First Millennia Credit Card",
  institution: "IDFC First Bank",
  last4: "3015",

  card_network: null,
  currency: "INR",
  credit_limit_minor: 500000,
  payment_due_day: 25,
  due_date_relationship: "following_month" as const,
};

const SUFFIX_PATTERN = /••••/;

describe("runNotificationChecks → production accountName construction (Prompt 9)", () => {
  it("passes a suffix-free accountName to checkBalanceThreshold for a bank account with last4 set", async () => {
    listAccounts.mockResolvedValue([bankWithSuffix]);
    const supabase = fakeSupabase();

    await runNotificationChecks(supabase as never);

    expect(checkBalanceThreshold).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: "acc-bank-1", accountName: "HDFC Savings Account" }),
      expect.anything(),
    );
    const call = checkBalanceThreshold.mock.calls[0]![0] as { accountName: string };
    expect(call.accountName).not.toMatch(SUFFIX_PATTERN);
    expect(call.accountName).not.toContain("8584");
  });

  it("passes a suffix-free accountName to checkCreditUtilization for a credit card with last4 set", async () => {
    listAccounts.mockResolvedValue([creditCardWithSuffix]);
    const supabase = fakeSupabase();

    await runNotificationChecks(supabase as never);

    expect(checkCreditUtilization).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: "acc-cc-1", accountName: "IDFC First Millennia Credit Card" }),
      expect.anything(),
    );
    const call = checkCreditUtilization.mock.calls[0]![0] as { accountName: string };
    expect(call.accountName).not.toMatch(SUFFIX_PATTERN);
    expect(call.accountName).not.toContain("3015");
  });

  it("passes a suffix-free accountName to checkCreditCardBillingReminder for a credit card with last4 set", async () => {
    listAccounts.mockResolvedValue([creditCardWithSuffix]);
    const supabase = fakeSupabase();

    await runNotificationChecks(supabase as never);

    expect(checkCreditCardBillingReminder).toHaveBeenCalled();
    for (const call of checkCreditCardBillingReminder.mock.calls) {
      const input = call[0] as { accountName: string };
      expect(input.accountName).toBe("IDFC First Millennia Credit Card");
      expect(input.accountName).not.toMatch(SUFFIX_PATTERN);
      expect(input.accountName).not.toContain("3015");
    }
  });

  it("never passes a raw 4-digit-suffix-bearing string for any account across a mixed bank+credit_card portfolio", async () => {
    listAccounts.mockResolvedValue([bankWithSuffix, creditCardWithSuffix]);
    const supabase = fakeSupabase();

    await runNotificationChecks(supabase as never);

    const allCalls = [
      ...checkBalanceThreshold.mock.calls,
      ...checkCreditUtilization.mock.calls,
      ...checkCreditCardBillingReminder.mock.calls,
    ];
    expect(allCalls.length).toBeGreaterThan(0);
    for (const call of allCalls) {
      const input = call[0] as { accountName?: string };
      if (input.accountName) expect(input.accountName).not.toMatch(SUFFIX_PATTERN);
    }
  });
});
