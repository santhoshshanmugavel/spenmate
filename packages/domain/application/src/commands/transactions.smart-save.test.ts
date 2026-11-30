/**
 * Regression tests for Fix 1: amount-change recapture in updateTransaction.
 * UpdateTransactionInput does not include a type field, so only amount edits
 * trigger the Smart Save reversal + recapture path.
 * Verifies:
 *   - expense amount change with confirmed alloc: reverses then recaptures
 *   - expense amount change with pending_cc alloc: reverses then recaptures
 *   - expense amount change with no prior alloc: initial capture
 *   - expense metadata-only edit: no reversal, no capture
 *   - excluded expense amount change: reverses, skips recapture
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { updateTransaction } from "./transactions.js";
import type { UpdateTransactionCommandInput } from "./transactions.js";

const mocks = vi.hoisted(() => ({
  getTransaction: vi.fn(),
  findAllocation: vi.fn(),
  reverseSmartSave: vi.fn(),
  updateTx: vi.fn(),
  checkExclusion: vi.fn(),
  capture: vi.fn(),
  recapture: vi.fn(),
  logFailure: vi.fn(),
}));

vi.mock("@spencare/domain-infra", () => ({
  getTransaction: (...args: unknown[]) => mocks.getTransaction(...args),
  findSmartSaveAllocationByTransaction: (...args: unknown[]) => mocks.findAllocation(...args),
  callReverseSmartSave: (...args: unknown[]) => mocks.reverseSmartSave(...args),
  callUpdateTransaction: (...args: unknown[]) => mocks.updateTx(...args),
  checkSmartSaveExclusion: (...args: unknown[]) => mocks.checkExclusion(...args),
  logSmartSaveCaptureFailure: (...args: unknown[]) => mocks.logFailure(...args),
  callCreateTransaction: vi.fn(),
  callDeleteTransaction: vi.fn(),
  callTransfer: vi.fn(),
}));

vi.mock("./smartSave.js", () => ({
  captureExpenseSmartSave: (...args: unknown[]) => mocks.capture(...args),
  recaptureExpenseSmartSave: (...args: unknown[]) => mocks.recapture(...args),
}));

vi.mock("../services/creditCardPayment.js", () => ({
  reversePaymentAllocation: vi.fn(),
}));

vi.mock("@spencare/validation", () => {
  const passthrough = { safeParse: (d: unknown) => ({ success: true as const, data: d }) };
  return {
    createTransactionSchema: passthrough,
    createTransferSchema: passthrough,
    updateTransactionSchema: passthrough,
  };
});

const baseTx = {
  id: "txn-1",
  user_id: "u1",
  type: "expense" as const,
  account_id: "acc-1",
  amount_minor: 50000,
  currency: "INR",
};

const makeCtx = () => ({
  userId: "u1",
  email: "t@t.com",
  supabase: {} as unknown,
  serviceRoleSupabase: {} as unknown,
});

// Schema is fully mocked (passthrough), so partial inputs are fine at runtime.
// Double-cast to satisfy TypeScript without touching the schema.
const input = (partial: { transactionId: string } & Record<string, unknown>) =>
  partial as unknown as UpdateTransactionCommandInput;

describe("updateTransaction — Smart Save lifecycle (Fix 1)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getTransaction.mockResolvedValue(baseTx);
    mocks.findAllocation.mockResolvedValue(null);
    mocks.reverseSmartSave.mockResolvedValue({ allocation_id: "alloc-1", idempotent: false, status: "reversed" });
    mocks.updateTx.mockResolvedValue({ ...baseTx, amount_minor: 60000 });
    mocks.checkExclusion.mockResolvedValue(false);
    mocks.capture.mockResolvedValue(null);
    mocks.recapture.mockResolvedValue(null);
    mocks.logFailure.mockResolvedValue(undefined);
  });

  it("expense amount change with confirmed alloc: reverses then recaptures", async () => {
    mocks.findAllocation.mockResolvedValue({ id: "alloc-1", status: "confirmed" });
    const result = await updateTransaction.execute(
      makeCtx() as never,
      input({ transactionId: "txn-1", amountMinor: 60000 }),
    );
    expect(result.ok).toBe(true);
    expect(mocks.reverseSmartSave).toHaveBeenCalledOnce();
    expect(mocks.recapture).toHaveBeenCalledOnce();
    expect(mocks.capture).not.toHaveBeenCalled();
  });

  it("expense amount change with pending_cc alloc: reverses then recaptures", async () => {
    mocks.findAllocation.mockResolvedValue({ id: "alloc-cc", status: "pending_cc" });
    const result = await updateTransaction.execute(
      makeCtx() as never,
      input({ transactionId: "txn-1", amountMinor: 60000 }),
    );
    expect(result.ok).toBe(true);
    expect(mocks.reverseSmartSave).toHaveBeenCalledOnce();
    expect(mocks.recapture).toHaveBeenCalledOnce();
    expect(mocks.capture).not.toHaveBeenCalled();
  });

  it("expense amount change with no prior alloc: triggers initial capture", async () => {
    mocks.findAllocation.mockResolvedValue(null);
    const result = await updateTransaction.execute(
      makeCtx() as never,
      input({ transactionId: "txn-1", amountMinor: 60000 }),
    );
    expect(result.ok).toBe(true);
    expect(mocks.reverseSmartSave).not.toHaveBeenCalled();
    expect(mocks.capture).toHaveBeenCalledOnce();
    expect(mocks.recapture).not.toHaveBeenCalled();
  });

  it("expense metadata-only edit: no reversal, no capture", async () => {
    const result = await updateTransaction.execute(
      makeCtx() as never,
      input({ transactionId: "txn-1", description: "coffee" }),
    );
    expect(result.ok).toBe(true);
    expect(mocks.reverseSmartSave).not.toHaveBeenCalled();
    expect(mocks.capture).not.toHaveBeenCalled();
    expect(mocks.recapture).not.toHaveBeenCalled();
  });

  it("excluded expense amount change: reverses, skips recapture", async () => {
    mocks.findAllocation.mockResolvedValue({ id: "alloc-1", status: "confirmed" });
    mocks.checkExclusion.mockResolvedValue(true);
    const result = await updateTransaction.execute(
      makeCtx() as never,
      input({ transactionId: "txn-1", amountMinor: 60000 }),
    );
    expect(result.ok).toBe(true);
    expect(mocks.reverseSmartSave).toHaveBeenCalledOnce();
    expect(mocks.recapture).not.toHaveBeenCalled();
    expect(mocks.capture).not.toHaveBeenCalled();
  });

  it("account change with active allocation: reverses then recaptures on new account", async () => {
    mocks.findAllocation.mockResolvedValue({ id: "alloc-1", status: "confirmed" });
    mocks.updateTx.mockResolvedValue({ ...baseTx, account_id: "acc-2" });
    const result = await updateTransaction.execute(
      makeCtx() as never,
      input({ transactionId: "txn-1", accountId: "acc-2" }),
    );
    expect(result.ok).toBe(true);
    expect(mocks.reverseSmartSave).toHaveBeenCalledOnce();
    expect(mocks.recapture).toHaveBeenCalledOnce();
    expect(mocks.capture).not.toHaveBeenCalled();
  });

  it("account change with no prior allocation: triggers initial capture on new account", async () => {
    mocks.findAllocation.mockResolvedValue(null);
    mocks.updateTx.mockResolvedValue({ ...baseTx, account_id: "acc-2" });
    const result = await updateTransaction.execute(
      makeCtx() as never,
      input({ transactionId: "txn-1", accountId: "acc-2" }),
    );
    expect(result.ok).toBe(true);
    expect(mocks.reverseSmartSave).not.toHaveBeenCalled();
    expect(mocks.capture).toHaveBeenCalledOnce();
    expect(mocks.recapture).not.toHaveBeenCalled();
  });

  it("same account id sent with no amount change: no Smart Save side effects", async () => {
    mocks.updateTx.mockResolvedValue(baseTx);
    const result = await updateTransaction.execute(
      makeCtx() as never,
      input({ transactionId: "txn-1", accountId: "acc-1" }), // same as existing.account_id
    );
    expect(result.ok).toBe(true);
    expect(mocks.reverseSmartSave).not.toHaveBeenCalled();
    expect(mocks.capture).not.toHaveBeenCalled();
    expect(mocks.recapture).not.toHaveBeenCalled();
  });
});
