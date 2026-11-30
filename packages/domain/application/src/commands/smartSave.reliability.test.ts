/**
 * Reliability regression tests: _captureTransaction routes to recapture
 * for reversed allocations (confirmed defects A2, A6, C).
 *
 * Root cause: capture_smart_save (P0006) rejects when ANY allocation row
 * exists for the transaction, including reversed rows. Without the fix,
 * _captureTransaction always routes to callCaptureSmartSave and always
 * fails for transactions that have ever been reversed.
 *
 * Fixes verified here:
 *   A6: second amount-edit after prior reversal — captureExpenseSmartSave
 *       now detects the reversed row and calls callRecaptureSmartSave.
 *   A2: recapture soft-fire fails → outbox worker (processClaimedOutboxJob
 *       → _captureTransaction) now succeeds via callRecaptureSmartSave.
 *   C:  get_pending_capture_retries excludes reversed rows (by design), so
 *       the outbox worker is the only retry path; it now works correctly.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { captureExpenseSmartSave, processClaimedOutboxJob } from "./smartSave.js";
import type { AuthContext } from "../types.js";
import type { ClaimedOutboxJob } from "@spencare/domain-infra";

const mocks = vi.hoisted(() => ({
  getSmartSaveConfig:             vi.fn(),
  getAccount:                     vi.fn(),
  checkSmartSaveExclusion:        vi.fn(),
  findSmartSaveAllocation:        vi.fn(),
  getPendingCaptureRetries:       vi.fn(),
  findReversedAllocId:            vi.fn(),
  countReversedEvents:            vi.fn(),
  callRecapture:                  vi.fn(),
  callCapture:                    vi.fn(),
  getSmartSaveEvent:              vi.fn(),
  markDone:                       vi.fn(),
  markDeadLetter:                 vi.fn(),
  releaseOutbox:                  vi.fn(),
  isAccountSelectedForSmartSave:  vi.fn(),
}));

vi.mock("@spencare/domain-core", () => ({
  Money: { fromMinorUnits: vi.fn().mockReturnValue({}) },
  calculateSmartSaveContribution: vi.fn().mockReturnValue({ amountMinorUnits: BigInt(500) }),
}));

vi.mock("@spencare/domain-infra", () => ({
  getSmartSaveConfig:                   (...a: unknown[]) => mocks.getSmartSaveConfig(...a),
  getAccount:                           (...a: unknown[]) => mocks.getAccount(...a),
  checkSmartSaveExclusion:              (...a: unknown[]) => mocks.checkSmartSaveExclusion(...a),
  findSmartSaveAllocationByTransaction: (...a: unknown[]) => mocks.findSmartSaveAllocation(...a),
  getPendingCaptureRetries:             (...a: unknown[]) => mocks.getPendingCaptureRetries(...a),
  findReversedSmartSaveAllocationId:    (...a: unknown[]) => mocks.findReversedAllocId(...a),
  countReversedSmartSaveEvents:         (...a: unknown[]) => mocks.countReversedEvents(...a),
  callRecaptureSmartSave:               (...a: unknown[]) => mocks.callRecapture(...a),
  callCaptureSmartSave:                 (...a: unknown[]) => mocks.callCapture(...a),
  getSmartSaveEvent:                    (...a: unknown[]) => mocks.getSmartSaveEvent(...a),
  markOutboxDone:                       (...a: unknown[]) => mocks.markDone(...a),
  markOutboxDeadLetter:                 (...a: unknown[]) => mocks.markDeadLetter(...a),
  releaseOutboxClaim:                   (...a: unknown[]) => mocks.releaseOutbox(...a),
  isAccountSelectedForSmartSave:        (...a: unknown[]) => mocks.isAccountSelectedForSmartSave(...a),
  logSmartSaveCaptureFailure:           vi.fn(),
  claimCaptureRetries:                  vi.fn(),
  callReleaseSmartSave:                 vi.fn(),
}));

const enabledConfig = {
  id: "cfg-1", user_id: "u1", currency: "INR",
  exclusion_threshold_minor: 100000,
  tiers: [{ minAmountMinor: 0, maxAmountMinor: null, roundUpToMinor: 0,
            fixedContributionMinor: 0, percentageNumerator: 1, percentageDenominator: 100 }],
  is_enabled: true,
};
const bankAccount = { id: "acc-1", user_id: "u1", type: "bank" };

function makeCtx(): AuthContext {
  return {
    userId: "u1",
    email: "t@t.com",
    supabase: {} as AuthContext["supabase"],
    serviceRoleSupabase: {} as AuthContext["serviceRoleSupabase"],
  };
}

describe("captureExpenseSmartSave — reversed allocation routing (A6)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSmartSaveConfig.mockResolvedValue(enabledConfig);
    mocks.getAccount.mockResolvedValue(bankAccount);
    mocks.checkSmartSaveExclusion.mockResolvedValue(false);
    mocks.findSmartSaveAllocation.mockResolvedValue(null);
    mocks.getPendingCaptureRetries.mockResolvedValue([]);
    mocks.findReversedAllocId.mockResolvedValue(null);
    mocks.countReversedEvents.mockResolvedValue(1);
    mocks.callCapture.mockResolvedValue({ allocation_id: "alloc-1", idempotent: false });
    mocks.callRecapture.mockResolvedValue({ allocation_id: "alloc-1", idempotent: false });
    mocks.isAccountSelectedForSmartSave.mockResolvedValue(true);
  });

  it("routes to callCaptureSmartSave when no prior allocation exists (normal path)", async () => {
    // findSmartSaveAllocation: first call during _captureTransaction (null),
    // second call for the return value (confirmed).
    mocks.findSmartSaveAllocation
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "alloc-1", status: "confirmed" });
    await captureExpenseSmartSave(makeCtx(), "txn-1", "acc-1", 50000, "INR");
    expect(mocks.callCapture).toHaveBeenCalledOnce();
    expect(mocks.callRecapture).not.toHaveBeenCalled();
  });

  it("routes to callRecaptureSmartSave when reversed allocation exists (A6)", async () => {
    mocks.findReversedAllocId.mockResolvedValue("alloc-reversed");
    mocks.findSmartSaveAllocation
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "alloc-reversed", status: "confirmed" });
    await captureExpenseSmartSave(makeCtx(), "txn-1", "acc-1", 50000, "INR");
    expect(mocks.callRecapture).toHaveBeenCalledOnce();
    expect(mocks.callCapture).not.toHaveBeenCalled();
  });

  it("uses recapture:{txnId}:{reversedCount} idempotency key", async () => {
    mocks.findReversedAllocId.mockResolvedValue("alloc-reversed");
    mocks.countReversedEvents.mockResolvedValue(2);
    mocks.findSmartSaveAllocation.mockResolvedValue(null);
    await captureExpenseSmartSave(makeCtx(), "txn-1", "acc-1", 50000, "INR");
    expect(mocks.callRecapture).toHaveBeenCalledWith(
      expect.anything(), "u1",
      expect.objectContaining({ idempotencyKey: "recapture:txn-1:2" }),
    );
  });

  it("returns existing allocation without calling capture or recapture", async () => {
    mocks.findSmartSaveAllocation.mockResolvedValue({ id: "alloc-1", status: "confirmed" });
    const result = await captureExpenseSmartSave(makeCtx(), "txn-1", "acc-1", 50000, "INR");
    expect(result).toEqual({ id: "alloc-1", status: "confirmed" });
    expect(mocks.callCapture).not.toHaveBeenCalled();
    expect(mocks.callRecapture).not.toHaveBeenCalled();
  });
});

describe("processClaimedOutboxJob — reversed allocation routing (A2 + C)", () => {
  const baseJob: ClaimedOutboxJob = {
    id: "job-1", user_id: "u1", event_id: "evt-1", status: "claimed",
    attempts: 1, claimed_at: null, lease_expires_at: null,
    claim_token: "tok-1", last_error: null,
  };
  const captureFailedEvent = {
    id: "evt-1", user_id: "u1", event_type: "capture_failed", currency: "INR",
    metadata: { transactionId: "txn-1", accountId: "acc-1", amountMinor: 50000 },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSmartSaveEvent.mockResolvedValue(captureFailedEvent);
    mocks.getSmartSaveConfig.mockResolvedValue(enabledConfig);
    mocks.getAccount.mockResolvedValue(bankAccount);
    mocks.checkSmartSaveExclusion.mockResolvedValue(false);
    mocks.findSmartSaveAllocation.mockResolvedValue(null);
    mocks.getPendingCaptureRetries.mockResolvedValue([]);
    mocks.findReversedAllocId.mockResolvedValue(null);
    mocks.countReversedEvents.mockResolvedValue(1);
    mocks.callRecapture.mockResolvedValue({ allocation_id: "alloc-1", idempotent: false });
    mocks.callCapture.mockResolvedValue({ allocation_id: "alloc-1", idempotent: false });
    mocks.markDone.mockResolvedValue(undefined);
    mocks.markDeadLetter.mockResolvedValue(undefined);
    mocks.isAccountSelectedForSmartSave.mockResolvedValue(true);
  });

  it("recaptures successfully via outbox worker when reversed allocation exists (A2)", async () => {
    mocks.findReversedAllocId.mockResolvedValue("alloc-reversed");
    mocks.findSmartSaveAllocation
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "alloc-reversed", status: "confirmed" });
    await processClaimedOutboxJob(makeCtx(), baseJob);
    expect(mocks.callRecapture).toHaveBeenCalledOnce();
    expect(mocks.markDone).toHaveBeenCalledWith(expect.anything(), "job-1", "tok-1");
    expect(mocks.markDeadLetter).not.toHaveBeenCalled();
  });

  it("dead-letters outbox job when transaction has no Smart Save config (ineligible)", async () => {
    mocks.getSmartSaveConfig.mockResolvedValue(null);
    await processClaimedOutboxJob(makeCtx(), baseJob);
    expect(mocks.markDeadLetter).toHaveBeenCalledWith(
      expect.anything(), "job-1", "tok-1", "transaction_ineligible",
    );
    expect(mocks.callCapture).not.toHaveBeenCalled();
    expect(mocks.callRecapture).not.toHaveBeenCalled();
  });
});

describe("processClaimedOutboxJob — terminal DB error classification", () => {
  /**
   * P0013/P0015 (account not selected) and P0014/P0016 (config disabled) are
   * permanent data-state errors. The outbox must dead-letter them immediately
   * rather than retrying. Network/transient failures must still follow backoff.
   */
  const baseJob: ClaimedOutboxJob = {
    id: "job-1", user_id: "u1", event_id: "evt-1", status: "claimed",
    attempts: 1, claimed_at: null, lease_expires_at: null,
    claim_token: "tok-1", last_error: null,
  };
  const captureFailedEvent = {
    id: "evt-1", user_id: "u1", event_type: "capture_failed", currency: "INR",
    metadata: { transactionId: "txn-1", accountId: "acc-1", amountMinor: 50000 },
  };

  function makePostgrestError(code: string, message: string) {
    return Object.assign(new Error(message), { code });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSmartSaveEvent.mockResolvedValue(captureFailedEvent);
    mocks.getSmartSaveConfig.mockResolvedValue(enabledConfig);
    mocks.getAccount.mockResolvedValue(bankAccount);
    mocks.checkSmartSaveExclusion.mockResolvedValue(false);
    mocks.findSmartSaveAllocation.mockResolvedValue(null);
    mocks.getPendingCaptureRetries.mockResolvedValue([]);
    mocks.findReversedAllocId.mockResolvedValue(null);
    mocks.countReversedEvents.mockResolvedValue(1);
    mocks.markDone.mockResolvedValue(undefined);
    mocks.markDeadLetter.mockResolvedValue(undefined);
    mocks.releaseOutbox.mockResolvedValue(undefined);
    mocks.isAccountSelectedForSmartSave.mockResolvedValue(true);
  });

  it("dead-letters immediately on P0013 (account not selected from capture RPC)", async () => {
    mocks.callCapture.mockRejectedValue(makePostgrestError("P0013", "account is not selected"));
    await processClaimedOutboxJob(makeCtx(), baseJob);
    expect(mocks.markDeadLetter).toHaveBeenCalledWith(
      expect.anything(), "job-1", "tok-1", "permanent_ineligibility:P0013",
    );
    expect(mocks.releaseOutbox).not.toHaveBeenCalled();
  });

  it("dead-letters immediately on P0015 (account not selected from recapture RPC)", async () => {
    mocks.findReversedAllocId.mockResolvedValue("alloc-reversed");
    mocks.callRecapture.mockRejectedValue(makePostgrestError("P0015", "account is not selected"));
    await processClaimedOutboxJob(makeCtx(), baseJob);
    expect(mocks.markDeadLetter).toHaveBeenCalledWith(
      expect.anything(), "job-1", "tok-1", "permanent_ineligibility:P0015",
    );
    expect(mocks.releaseOutbox).not.toHaveBeenCalled();
  });

  it("dead-letters immediately on P0014 (config disabled in capture RPC)", async () => {
    mocks.callCapture.mockRejectedValue(makePostgrestError("P0014", "smart save config is disabled"));
    await processClaimedOutboxJob(makeCtx(), baseJob);
    expect(mocks.markDeadLetter).toHaveBeenCalledWith(
      expect.anything(), "job-1", "tok-1", "permanent_ineligibility:P0014",
    );
    expect(mocks.releaseOutbox).not.toHaveBeenCalled();
  });

  it("dead-letters immediately on P0016 (config disabled in recapture RPC)", async () => {
    mocks.findReversedAllocId.mockResolvedValue("alloc-reversed");
    mocks.callRecapture.mockRejectedValue(makePostgrestError("P0016", "smart save config is disabled"));
    await processClaimedOutboxJob(makeCtx(), baseJob);
    expect(mocks.markDeadLetter).toHaveBeenCalledWith(
      expect.anything(), "job-1", "tok-1", "permanent_ineligibility:P0016",
    );
    expect(mocks.releaseOutbox).not.toHaveBeenCalled();
  });

  it("releases with backoff on transient network error (not terminal)", async () => {
    mocks.callCapture.mockRejectedValue(new Error("connection refused"));
    await processClaimedOutboxJob(makeCtx(), baseJob);
    expect(mocks.releaseOutbox).toHaveBeenCalledWith(
      expect.anything(), "job-1", "tok-1", "connection refused",
    );
    expect(mocks.markDeadLetter).not.toHaveBeenCalled();
  });

  it("dead-letters on max attempts even for transient errors", async () => {
    const maxAttemptsJob = { ...baseJob, attempts: 10 };
    mocks.callCapture.mockRejectedValue(new Error("connection refused"));
    await processClaimedOutboxJob(makeCtx(), maxAttemptsJob);
    expect(mocks.markDeadLetter).toHaveBeenCalledWith(
      expect.anything(), "job-1", "tok-1", "connection refused",
    );
    expect(mocks.releaseOutbox).not.toHaveBeenCalled();
  });
});

describe("captureExpenseSmartSave — deselected account regression (P0 bug)", () => {
  /**
   * Regression: a deselected account must not receive a Smart Save capture.
   * Root cause: isAccountSelectedForSmartSave result could be stale (Next.js
   * Data Cache in a fire-and-forget detached context). The DB-level guard in
   * capture_smart_save RPC is now the authoritative gate; this test verifies
   * the TypeScript layer also returns null when the account is deselected.
   */
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSmartSaveConfig.mockResolvedValue(enabledConfig);
    mocks.getAccount.mockResolvedValue(bankAccount);
    mocks.checkSmartSaveExclusion.mockResolvedValue(false);
    mocks.findSmartSaveAllocation.mockResolvedValue(null);
    mocks.getPendingCaptureRetries.mockResolvedValue([]);
    mocks.findReversedAllocId.mockResolvedValue(null);
    mocks.isAccountSelectedForSmartSave.mockResolvedValue(false); // account deselected
  });

  it("returns null and does not capture when account is deselected", async () => {
    const result = await captureExpenseSmartSave(makeCtx(), "txn-1", "acc-1", 50000, "INR");
    expect(result).toBeNull();
    expect(mocks.callCapture).not.toHaveBeenCalled();
    expect(mocks.callRecapture).not.toHaveBeenCalled();
  });

  it("does not capture even when retries are pending for the same account", async () => {
    // A deselected account must not capture via the outbox retry path either.
    mocks.getPendingCaptureRetries.mockResolvedValue([
      { transaction_id: "txn-old", account_id: "acc-1", amount_minor: 30000, currency: "INR" },
    ]);
    const result = await captureExpenseSmartSave(makeCtx(), "txn-1", "acc-1", 50000, "INR");
    expect(result).toBeNull();
    expect(mocks.callCapture).not.toHaveBeenCalled();
  });
});
