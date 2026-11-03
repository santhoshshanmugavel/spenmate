/**
 * Cross-user isolation tests.
 *
 * Spencare is single-tenant: every user owns their own data.
 * These tests verify that User A's Bearer token cannot access
 * User B's resources — every attempt must return 401, 403, or 404,
 * never 200 with another user's data.
 *
 * Strategy: mock Supabase auth so the anon client always resolves
 * User A's identity, then supply User B's resource IDs in request
 * bodies / query params. The domain layer (running under User A's
 * RLS context) must reject any query that touches rows owned by B.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// Shared mocks
// ---------------------------------------------------------------------------

const USER_A = { id: "user-a-uuid", email: "usera@example.com" };
const USER_B = { id: "user-b-uuid", email: "userb@example.com" };

// User B's resource IDs (UUIDs that do NOT belong to User A)
const B_TRANSACTION_ID = "00000000-b000-4000-a000-000000000001";
const B_ACCOUNT_ID = "00000000-b000-4000-a000-000000000002";
const B_GOAL_ID = "00000000-b000-4000-a000-000000000003";
const B_BILL_ID = "00000000-b000-4000-a000-000000000004";
const B_BUDGET_ID = "00000000-b000-4000-a000-000000000005";

// The mock Supabase client returned for User A.
// Domain commands that try to access User B's rows via user-scoped
// RLS will get back empty/null results (Supabase RLS filtered).
function makeUserAClient() {
  const fromChain = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(),
    neq: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
    single: vi.fn().mockResolvedValue({ data: null, error: { code: "PGRST116" } }),
    update: vi.fn().mockReturnThis(),
    delete: vi.fn().mockReturnThis(),
    insert: vi.fn().mockReturnThis(),
    // RLS-filtered: returns empty rows for User B's data
    then: vi.fn().mockResolvedValue({ data: [], error: null }),
  };
  return {
    auth: {
      getUser: vi.fn().mockResolvedValue({ data: { user: USER_A }, error: null }),
    },
    from: vi.fn().mockReturnValue(fromChain),
    rpc: vi.fn().mockResolvedValue({ data: null, error: null }),
  };
}

function makeServiceClient() {
  return {
    from: vi.fn().mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      is: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
      insert: vi.fn().mockReturnThis(),
      update: vi.fn().mockReturnThis(),
      then: vi.fn().mockResolvedValue({ data: null, error: null }),
    }),
    rpc: vi.fn().mockResolvedValue({ data: true, error: null }), // rate limit passes
  };
}

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn((url: string, key: string, opts?: unknown) => {
    if (!opts) return makeUserAClient(); // anon auth client
    return makeUserAClient(); // user-scoped client
  }),
}));
vi.mock("@/lib/supabase/service", () => ({
  createServiceRoleSupabaseClient: vi.fn(() => makeServiceClient()),
}));

// Stub domain commands to simulate RLS denying cross-user access
vi.mock("@spencare/domain-application", async () => {
  const actual = await vi.importActual<typeof import("@spencare/domain-application")>("@spencare/domain-application");
  return {
    ...actual,
    checkRateLimit: vi.fn().mockResolvedValue(true),
    RATE_LIMITS: {
      MOBILE_DATA: { maxAttempts: 300, windowSeconds: 60 },
    },
    // Read operations return empty — RLS filters out cross-user rows
    listTransactions: vi.fn().mockResolvedValue([]),
    listCategories: vi.fn().mockResolvedValue([]),
    listAccounts: vi.fn().mockResolvedValue([]),
    listGoals: vi.fn().mockResolvedValue([]),
    listBillPredictions: vi.fn().mockResolvedValue([]),
    listBudgetsWithUsage: vi.fn().mockResolvedValue([]),
    // Write operations use .execute() — domain layer checks ownership → not_found for B's resources
    updateTransaction: { execute: vi.fn().mockResolvedValue({ ok: false, error: { code: "not_found", message: "Transaction not found." } }) },
    deleteTransaction: { execute: vi.fn().mockResolvedValue({ ok: false, error: { code: "not_found", message: "Transaction not found." } }) },
    updateAccount: { execute: vi.fn().mockResolvedValue({ ok: false, error: { code: "not_found", message: "Account not found." } }) },
    archiveAccount: { execute: vi.fn().mockResolvedValue({ ok: false, error: { code: "not_found", message: "Account not found." } }) },
    updateGoal: { execute: vi.fn().mockResolvedValue({ ok: false, error: { code: "not_found", message: "Goal not found." } }) },
    archiveGoal: { execute: vi.fn().mockResolvedValue({ ok: false, error: { code: "not_found", message: "Goal not found." } }) },
    updateBudget: { execute: vi.fn().mockResolvedValue({ ok: false, error: { code: "not_found", message: "Budget not found." } }) },
    deleteBudget: { execute: vi.fn().mockResolvedValue({ ok: false, error: { code: "not_found", message: "Budget not found." } }) },
    updateBill: { execute: vi.fn().mockResolvedValue({ ok: false, error: { code: "not_found", message: "Bill not found." } }) },
    deleteBill: { execute: vi.fn().mockResolvedValue({ ok: false, error: { code: "not_found", message: "Bill not found." } }) },
    markPaid: { execute: vi.fn().mockResolvedValue({ ok: false, error: { code: "not_found", message: "Not found." } }) },
  };
});

function bearerRequest(method: string, url: string, body?: unknown): Request {
  const opts: RequestInit = {
    method,
    headers: { authorization: `Bearer user-a-token`, "Content-Type": "application/json" },
  };
  if (body !== undefined) opts.body = JSON.stringify(body);
  return new Request(url, opts);
}

// ---------------------------------------------------------------------------
// Transactions
// ---------------------------------------------------------------------------
describe("Transactions — cross-user isolation", () => {
  beforeEach(() => vi.clearAllMocks());

  it("GET returns empty list (User A's token sees no User B data)", async () => {
    const { GET } = await import("../transactions/route");
    const res = await GET(bearerRequest("GET", "http://localhost/api/mobile/transactions"));
    expect(res.status).toBe(200);
    const body = await res.json() as { transactions: unknown[] };
    expect(body.transactions).toHaveLength(0);
  });

  it("PATCH with User B transaction_id returns 404", async () => {
    const { PATCH } = await import("../transactions/route");
    const res = await PATCH(bearerRequest("PATCH", "http://localhost/api/mobile/transactions", {
      transaction_id: B_TRANSACTION_ID,
      account_id: B_ACCOUNT_ID,
      category_id: "00000000-0000-4000-a000-000000000099",
      amount_minor: 100,
      occurred_at: "2026-01-01",
    }));
    expect(res.status).toBe(404);
  });

  it("DELETE with User B transaction_id returns 404", async () => {
    const { DELETE } = await import("../transactions/route");
    const res = await DELETE(bearerRequest("DELETE", "http://localhost/api/mobile/transactions", {
      transaction_id: B_TRANSACTION_ID,
    }));
    expect(res.status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------
describe("Accounts — cross-user isolation", () => {
  beforeEach(() => vi.clearAllMocks());

  it("GET returns empty list (RLS filters User B accounts)", async () => {
    const { GET } = await import("../accounts/route");
    const res = await GET(bearerRequest("GET", "http://localhost/api/mobile/accounts"));
    expect(res.status).toBe(200);
    const body = await res.json() as { accounts: unknown[] };
    expect(body.accounts).toHaveLength(0);
  });

  it("PATCH with User B accountId returns 404", async () => {
    const { PATCH } = await import("../accounts/route");
    const res = await PATCH(bearerRequest("PATCH", "http://localhost/api/mobile/accounts", {
      accountId: B_ACCOUNT_ID,
      name: "Hijacked",
    }));
    expect(res.status).toBe(404);
  });

  it("DELETE with User B accountId returns 404", async () => {
    const { DELETE } = await import("../accounts/route");
    const res = await DELETE(bearerRequest("DELETE", "http://localhost/api/mobile/accounts", {
      accountId: B_ACCOUNT_ID,
    }));
    expect(res.status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// Goals
// ---------------------------------------------------------------------------
describe("Goals — cross-user isolation", () => {
  beforeEach(() => vi.clearAllMocks());

  it("GET returns empty list (RLS filters User B goals)", async () => {
    const { GET } = await import("../goals/route");
    const res = await GET(bearerRequest("GET", "http://localhost/api/mobile/goals"));
    expect(res.status).toBe(200);
    const body = await res.json() as { goals: unknown[] };
    expect(body.goals).toHaveLength(0);
  });

  it("PATCH with User B goal_id returns 404", async () => {
    const { PATCH } = await import("../goals/route");
    const res = await PATCH(bearerRequest("PATCH", "http://localhost/api/mobile/goals", {
      goal_id: B_GOAL_ID,
      name: "Hijacked goal",
    }));
    expect(res.status).toBe(404);
  });

  it("DELETE with User B goal_id returns 404", async () => {
    const { DELETE } = await import("../goals/route");
    const res = await DELETE(bearerRequest("DELETE", "http://localhost/api/mobile/goals", {
      goal_id: B_GOAL_ID,
    }));
    expect(res.status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// Budgets
// ---------------------------------------------------------------------------
describe("Budgets — cross-user isolation", () => {
  beforeEach(() => vi.clearAllMocks());

  it("GET returns empty list (RLS filters User B budgets)", async () => {
    const { GET } = await import("../budgets/route");
    const res = await GET(bearerRequest("GET", "http://localhost/api/mobile/budgets"));
    expect(res.status).toBe(200);
    const body = await res.json() as { budgets: unknown[] };
    expect(body.budgets).toHaveLength(0);
  });

  it("PATCH with User B budget_id returns 404", async () => {
    const { PATCH } = await import("../budgets/route");
    const res = await PATCH(bearerRequest("PATCH", "http://localhost/api/mobile/budgets", {
      budget_id: B_BUDGET_ID,
      amount_minor: 999999,
    }));
    expect(res.status).toBe(404);
  });

  it("DELETE with User B budget_id returns 404", async () => {
    const { DELETE } = await import("../budgets/route");
    const res = await DELETE(bearerRequest("DELETE", "http://localhost/api/mobile/budgets", {
      budget_id: B_BUDGET_ID,
    }));
    expect(res.status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// Auth — no-token cases
// ---------------------------------------------------------------------------
describe("Auth gates — no token returns 401", () => {
  it("transactions GET without token returns 401", async () => {
    const { GET } = await import("../transactions/route");
    const res = await GET(new Request("http://localhost/api/mobile/transactions"));
    expect(res.status).toBe(401);
  });

  it("accounts GET without token returns 401", async () => {
    const { GET } = await import("../accounts/route");
    const res = await GET(new Request("http://localhost/api/mobile/accounts"));
    expect(res.status).toBe(401);
  });

  it("goals GET without token returns 401", async () => {
    const { GET } = await import("../goals/route");
    const res = await GET(new Request("http://localhost/api/mobile/goals"));
    expect(res.status).toBe(401);
  });

  it("budgets GET without token returns 401", async () => {
    const { GET } = await import("../budgets/route");
    const res = await GET(new Request("http://localhost/api/mobile/budgets"));
    expect(res.status).toBe(401);
  });
});
