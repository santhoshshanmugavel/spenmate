/**
 * Tests for Smart Save path selection in removeFromSmartSaveExclusionAction.
 * Verifies that:
 *   - never-captured transactions go through captureExpenseSmartSave
 *   - previously-reversed transactions go through recaptureExpenseSmartSave
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// vi.hoisted ensures these are available when vi.mock factories run (before imports)
const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  fromFn: vi.fn(),
  removeExclusion: vi.fn(),
  findAllocation: vi.fn(),
  getTransaction: vi.fn(),
  capture: vi.fn(),
  recapture: vi.fn(),
  reverseSmartSave: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

vi.mock("@/lib/supabase/server", () => ({
  createServerSupabaseClient: vi.fn(async () => ({
    auth: { getUser: mocks.getUser },
    from: mocks.fromFn,
  })),
}));
vi.mock("@/lib/supabase/service", () => ({
  createServiceRoleSupabaseClient: vi.fn(() => ({})),
}));

vi.mock("@spencare/domain-infra", () => ({
  findSmartSaveAllocationByTransaction: (...args: unknown[]) => mocks.findAllocation(...args),
  callReverseSmartSave: (...args: unknown[]) => mocks.reverseSmartSave(...args),
  checkSmartSaveExclusion: vi.fn(async () => false),
  createSmartSaveExclusion: vi.fn(),
  removeSmartSaveExclusion: (...args: unknown[]) => mocks.removeExclusion(...args),
  listSmartSaveAllocationsByTransactionIds: vi.fn(async () => []),
  getTransaction: (...args: unknown[]) => mocks.getTransaction(...args),
}));

vi.mock("@spencare/domain-application", () => ({
  captureExpenseSmartSave: (...args: unknown[]) => mocks.capture(...args),
  recaptureExpenseSmartSave: (...args: unknown[]) => mocks.recapture(...args),
}));

const baseTx = {
  id: "txn-1",
  user_id: "u1",
  type: "expense" as const,
  account_id: "acc-1",
  amount_minor: 45000,
  currency: "INR",
};

function makeSupabaseChain(reversedRowData: { id: string } | null) {
  const chain = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data: reversedRowData, error: null }),
  };
  mocks.fromFn.mockReturnValue(chain);
  return chain;
}

describe("removeFromSmartSaveExclusionAction — capture path selection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getUser.mockResolvedValue({ data: { user: { id: "u1", email: "t@t.com" } } });
    mocks.removeExclusion.mockResolvedValue(undefined);
    mocks.findAllocation.mockResolvedValue(null);
    mocks.getTransaction.mockResolvedValue(baseTx);
    mocks.capture.mockResolvedValue(null);
    mocks.recapture.mockResolvedValue(null);
  });

  it("calls captureExpenseSmartSave when no allocation row exists (never captured)", async () => {
    makeSupabaseChain(null); // no reversed row
    const { removeFromSmartSaveExclusionAction } = await import("./actions");
    await removeFromSmartSaveExclusionAction("txn-1");
    expect(mocks.capture).toHaveBeenCalledOnce();
    expect(mocks.recapture).not.toHaveBeenCalled();
  });

  it("calls recaptureExpenseSmartSave when a reversed allocation exists", async () => {
    makeSupabaseChain({ id: "alloc-1" }); // reversed row present
    const { removeFromSmartSaveExclusionAction } = await import("./actions");
    await removeFromSmartSaveExclusionAction("txn-1");
    expect(mocks.recapture).toHaveBeenCalledOnce();
    expect(mocks.capture).not.toHaveBeenCalled();
  });

  it("skips capture entirely when an active allocation already exists", async () => {
    mocks.findAllocation.mockResolvedValue({ id: "alloc-active", status: "confirmed" });
    const { removeFromSmartSaveExclusionAction } = await import("./actions");
    await removeFromSmartSaveExclusionAction("txn-1");
    expect(mocks.capture).not.toHaveBeenCalled();
    expect(mocks.recapture).not.toHaveBeenCalled();
  });

  it("skips capture when transaction is not an expense", async () => {
    mocks.getTransaction.mockResolvedValue({ ...baseTx, type: "income" });
    makeSupabaseChain(null);
    const { removeFromSmartSaveExclusionAction } = await import("./actions");
    await removeFromSmartSaveExclusionAction("txn-1");
    expect(mocks.capture).not.toHaveBeenCalled();
    expect(mocks.recapture).not.toHaveBeenCalled();
  });
});

describe("excludeFromSmartSaveAction — pool reversal consistency (Fix 2)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getUser.mockResolvedValue({ data: { user: { id: "u1", email: "t@t.com" } } });
    mocks.findAllocation.mockResolvedValue(null);
    mocks.reverseSmartSave.mockResolvedValue({ allocation_id: "alloc-1", idempotent: false, status: "reversed" });
  });

  it("confirmed allocation: reverses before creating exclusion", async () => {
    mocks.findAllocation.mockResolvedValue({ id: "alloc-1", status: "confirmed" });
    const { excludeFromSmartSaveAction } = await import("./actions");
    const result = await excludeFromSmartSaveAction("txn-1");
    expect(result.ok).toBe(true);
    expect(mocks.reverseSmartSave).toHaveBeenCalledOnce();
  });

  it("pending_cc allocation: reverses before creating exclusion", async () => {
    mocks.findAllocation.mockResolvedValue({ id: "alloc-cc", status: "pending_cc" });
    const { excludeFromSmartSaveAction } = await import("./actions");
    const result = await excludeFromSmartSaveAction("txn-1");
    expect(result.ok).toBe(true);
    expect(mocks.reverseSmartSave).toHaveBeenCalledOnce();
  });

  it("no allocation: skips reversal, creates exclusion", async () => {
    const { excludeFromSmartSaveAction } = await import("./actions");
    const result = await excludeFromSmartSaveAction("txn-1");
    expect(result.ok).toBe(true);
    expect(mocks.reverseSmartSave).not.toHaveBeenCalled();
  });

  it("reversal failure: propagates error, exclusion not created", async () => {
    mocks.findAllocation.mockResolvedValue({ id: "alloc-1", status: "confirmed" });
    mocks.reverseSmartSave.mockRejectedValue(new Error("reversal_failed"));
    const { excludeFromSmartSaveAction } = await import("./actions");
    const result = await excludeFromSmartSaveAction("txn-1");
    expect(result.ok).toBe(false);
    expect((result as { ok: false; error: string }).error).toContain("reversal_failed");
  });
});
