/**
 * Sprint 1 — R1/R3 regression tests for captureReview commands.
 *
 * Key invariants tested:
 *  R1: concurrent acceptance is idempotent — claimCaptureCandidate's atomic
 *      conditional UPDATE prevents duplicate transactions.
 *  R3: accept with null occurred_at returns "incomplete" before claiming.
 *  Existing: accept of an already-actioned candidate returns "already_actioned".
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { acceptCaptureCandidate, editCaptureCandidate, reconcileAcceptedCandidates } from "./captureReview.js";
import type { AuthContext } from "../types.js";
import type { UpdateCaptureCandidateInput } from "@spencare/domain-infra";

// ---------------------------------------------------------------------------
// Minimal mocks — only the functions captureReview.ts actually imports
// ---------------------------------------------------------------------------

vi.mock("@spencare/domain-infra", () => ({
  getCaptureCandidate: vi.fn(),
  listCaptureCandidates: vi.fn(),
  listCaptureCandidatesBatch: vi.fn(),
  CAPTURE_CANDIDATES_BATCH_SIZE: 500,
  updateCaptureCandidate: vi.fn(),
  claimCaptureCandidate: vi.fn(),
  listTransactions: vi.fn(),
}));

vi.mock("../queries/getProfile.js", () => ({
  getProfile: vi.fn().mockResolvedValue({ privacy_mode_enabled: false }),
}));

vi.mock("./confirmation.js", () => ({
  proposeCommand: vi.fn(),
  confirmCommand: vi.fn(),
}));

import {
  getCaptureCandidate,
  claimCaptureCandidate,
  updateCaptureCandidate,
  listCaptureCandidates,
  listCaptureCandidatesBatch,
  listTransactions,
} from "@spencare/domain-infra";
import { proposeCommand, confirmCommand } from "./confirmation.js";

const mockGetCandidate = vi.mocked(getCaptureCandidate);
const mockClaim = vi.mocked(claimCaptureCandidate);
const mockUpdate = vi.mocked(updateCaptureCandidate);
const mockListCandidates = vi.mocked(listCaptureCandidates);
const mockListCandidatesBatch = vi.mocked(listCaptureCandidatesBatch);
const mockListTransactions = vi.mocked(listTransactions);
const mockPropose = vi.mocked(proposeCommand);
const mockConfirm = vi.mocked(confirmCommand);

function makeCtx(): AuthContext {
  return {
    userId: "user-1",
    email: "test@example.com",
    supabase: {} as AuthContext["supabase"],
    serviceRoleSupabase: {} as AuthContext["serviceRoleSupabase"],
  };
}

function makePendingCandidate(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "cand-1",
    user_id: "user-1",
    capture_event_id: "evt-1",
    direction: "expense",
    amount_minor: 50000,
    currency: "INR",
    occurred_at: "2026-11-07",
    date_source: "parser_extracted" as const,
    merchant: "Swiggy",
    description: null,
    account_id: "acct-1",
    category_id: "cat-1",
    review_status: "pending" as const,
    created_transaction_id: null,
    created_at: "2026-11-07T00:00:00Z",
    updated_at: "2026-11-07T00:00:00Z",
    ...overrides,
  };
}

function fullProposalResult() {
  return {
    confirmationId: "conf-1",
    summary: "mock",
    fields: [],
    expiresAt: "2099-01-01T00:00:00Z",
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPropose.mockResolvedValue(fullProposalResult() as never);
  mockConfirm.mockResolvedValue({ ok: true, result: { id: "txn-1" } } as never);
  mockUpdate.mockResolvedValue(makePendingCandidate() as never);
});

// ---------------------------------------------------------------------------
// R1: concurrent acceptance
// ---------------------------------------------------------------------------

describe("acceptCaptureCandidate — R1 race condition", () => {
  it("succeeds when claim wins (claimCaptureCandidate returns the row)", async () => {
    const candidate = makePendingCandidate();
    mockGetCandidate.mockResolvedValue(candidate as never);
    mockClaim.mockResolvedValue(candidate as never);

    const result = await acceptCaptureCandidate(makeCtx(), "cand-1");

    expect(result.ok).toBe(true);
    expect(mockClaim).toHaveBeenCalledOnce();
    // updateCaptureCandidate must NOT set reviewStatus again — only createdTransactionId
    const patch = mockUpdate.mock.calls[0]?.[3] as UpdateCaptureCandidateInput;
    expect(patch).not.toHaveProperty("reviewStatus");
    expect(patch).toHaveProperty("createdTransactionId", "txn-1");
  });

  it("returns already_actioned when claim loses the race (claimCaptureCandidate returns null)", async () => {
    const candidate = makePendingCandidate();
    mockGetCandidate.mockResolvedValue(candidate as never);
    // Simulate losing the race: atomic UPDATE matched no rows
    mockClaim.mockResolvedValue(null);

    const result = await acceptCaptureCandidate(makeCtx(), "cand-1");

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("already_actioned");
    // No transaction must be created
    expect(mockPropose).not.toHaveBeenCalled();
  });

  it("rolls back claim to 'edited' when confirmCommand fails after claiming", async () => {
    const candidate = makePendingCandidate();
    mockGetCandidate.mockResolvedValue(candidate as never);
    mockClaim.mockResolvedValue(candidate as never);
    mockConfirm.mockResolvedValue({ ok: false, error: { code: "unknown_error", message: "DB error" } } as never);

    const result = await acceptCaptureCandidate(makeCtx(), "cand-1");

    expect(result.ok).toBe(false);
    // Rollback: updateCaptureCandidate called with reviewStatus: "edited"
    const rollbackPatch = mockUpdate.mock.calls
      .map(([, , , p]) => p as UpdateCaptureCandidateInput)
      .find((p) => p?.reviewStatus === "edited");
    expect(rollbackPatch).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// Pre-claim validation
// ---------------------------------------------------------------------------

describe("acceptCaptureCandidate — validation before claim", () => {
  it("returns not_found when candidate does not exist", async () => {
    mockGetCandidate.mockResolvedValue(null);

    const result = await acceptCaptureCandidate(makeCtx(), "missing");

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("not_found");
    expect(mockClaim).not.toHaveBeenCalled();
  });

  it("returns already_actioned without claiming when candidate is already accepted", async () => {
    mockGetCandidate.mockResolvedValue(makePendingCandidate({ review_status: "accepted" }) as never);

    const result = await acceptCaptureCandidate(makeCtx(), "cand-1");

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("already_actioned");
    expect(mockClaim).not.toHaveBeenCalled();
  });

  it("returns incomplete when occurred_at is null (R3)", async () => {
    mockGetCandidate.mockResolvedValue(
      makePendingCandidate({ occurred_at: null, date_source: null }) as never,
    );

    const result = await acceptCaptureCandidate(makeCtx(), "cand-1");

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("incomplete");
    expect(mockClaim).not.toHaveBeenCalled();
  });

  it("returns incomplete when amount_minor is null", async () => {
    mockGetCandidate.mockResolvedValue(makePendingCandidate({ amount_minor: null }) as never);

    const result = await acceptCaptureCandidate(makeCtx(), "cand-1");

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("incomplete");
  });

  it("returns direction_required when direction is transfer", async () => {
    mockGetCandidate.mockResolvedValue(makePendingCandidate({ direction: "transfer" }) as never);

    const result = await acceptCaptureCandidate(makeCtx(), "cand-1");

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("direction_required");
  });
});

// ---------------------------------------------------------------------------
// Failure injection: proposeCommand throws
// ---------------------------------------------------------------------------

describe("acceptCaptureCandidate — proposeCommand exception", () => {
  it("rolls back to 'edited' and returns internal_error when proposeCommand throws", async () => {
    const candidate = makePendingCandidate();
    mockGetCandidate.mockResolvedValue(candidate as never);
    mockClaim.mockResolvedValue(candidate as never);
    mockPropose.mockRejectedValue(new Error("DB outage") as never);

    const result = await acceptCaptureCandidate(makeCtx(), "cand-1");

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("internal_error");
    // No transaction created
    expect(mockConfirm).not.toHaveBeenCalled();
    // Candidate rolled back to 'edited' so it can be retried
    const rollback = mockUpdate.mock.calls
      .map(([, , , p]) => p as UpdateCaptureCandidateInput)
      .find((p) => p?.reviewStatus === "edited");
    expect(rollback).toBeDefined();
  });

  it("swallows rollback failure after proposeCommand throws (double-fault)", async () => {
    const candidate = makePendingCandidate();
    mockGetCandidate.mockResolvedValue(candidate as never);
    mockClaim.mockResolvedValue(candidate as never);
    mockPropose.mockRejectedValue(new Error("DB outage") as never);
    mockUpdate.mockRejectedValue(new Error("also broken") as never);

    // Must not throw — both proposeCommand and rollback update failed
    const result = await acceptCaptureCandidate(makeCtx(), "cand-1");

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("internal_error");
  });
});

// ---------------------------------------------------------------------------
// Failure injection: success-path link update fails
// ---------------------------------------------------------------------------

describe("acceptCaptureCandidate — transaction link update fails", () => {
  it("returns ok and swallows link failure when updateCaptureCandidate throws after success", async () => {
    const candidate = makePendingCandidate();
    mockGetCandidate.mockResolvedValue(candidate as never);
    mockClaim.mockResolvedValue(candidate as never);
    // confirmCommand succeeds — transaction committed
    mockConfirm.mockResolvedValue({ ok: true, result: { id: "txn-1" } } as never);
    // link update fails
    mockUpdate.mockRejectedValue(new Error("link update outage") as never);

    // Must not throw — transaction was committed, link failure is non-fatal
    const result = await acceptCaptureCandidate(makeCtx(), "cand-1");

    expect(result.ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Idempotency: retry after partial failure
// ---------------------------------------------------------------------------

describe("acceptCaptureCandidate — retry after proposeCommand failure", () => {
  it("succeeds on retry after candidate was rolled back to 'edited'", async () => {
    // After a proposeCommand failure the candidate is back to 'edited'.
    // The next acceptance attempt should succeed.
    const editedCandidate = makePendingCandidate({ review_status: "edited" });
    mockGetCandidate.mockResolvedValue(editedCandidate as never);
    mockClaim.mockResolvedValue(editedCandidate as never);

    const result = await acceptCaptureCandidate(makeCtx(), "cand-1");

    expect(result.ok).toBe(true);
    expect(mockPropose).toHaveBeenCalledOnce();
  });
});

// ---------------------------------------------------------------------------
// A1: reconcileAcceptedCandidates
// ---------------------------------------------------------------------------

function makeAcceptedUnlinkedCandidate(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    ...makePendingCandidate({ review_status: "accepted" as const }),
    created_transaction_id: null,
    updated_at: "2026-11-07T10:00:00Z",
    ...overrides,
  };
}

function makeTransactionRow(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "txn-99",
    user_id: "user-1",
    account_id: "acct-1",
    type: "expense",
    amount_minor: 50000,
    currency: "INR",
    occurred_at: "2026-11-07",
    transfer_pair_id: null,
    created_at: "2026-11-07T10:01:00Z",
    updated_at: "2026-11-07T10:01:00Z",
    ...overrides,
  };
}

describe("reconcileAcceptedCandidates", () => {
  it("returns empty outcomes and truncated:false when no unlinked accepted candidates", async () => {
    mockListCandidatesBatch.mockResolvedValue([] as never);
    const result = await reconcileAcceptedCandidates(makeCtx());
    expect(result.outcomes).toEqual([]);
    expect(result.truncated).toBe(false);
  });

  it("links a matching transaction and writes the id back", async () => {
    const candidate = makeAcceptedUnlinkedCandidate();
    mockListCandidatesBatch.mockResolvedValue([candidate] as never);
    mockListTransactions.mockResolvedValue([makeTransactionRow()] as never);
    mockUpdate.mockResolvedValue(candidate as never);

    const { outcomes } = await reconcileAcceptedCandidates(makeCtx());

    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]?.status).toBe("linked");
    expect(outcomes[0]?.transactionId).toBe("txn-99");
    const patch = mockUpdate.mock.calls[0]?.[3] as Record<string, unknown>;
    expect(patch).toHaveProperty("createdTransactionId", "txn-99");
  });

  it("returns no_transaction_found when no matching transaction exists", async () => {
    const candidate = makeAcceptedUnlinkedCandidate();
    mockListCandidatesBatch.mockResolvedValue([candidate] as never);
    mockListTransactions.mockResolvedValue([] as never);

    const { outcomes } = await reconcileAcceptedCandidates(makeCtx());

    expect(outcomes[0]?.status).toBe("no_transaction_found");
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("returns ambiguous when multiple transactions match", async () => {
    const candidate = makeAcceptedUnlinkedCandidate();
    mockListCandidatesBatch.mockResolvedValue([candidate] as never);
    mockListTransactions.mockResolvedValue([
      makeTransactionRow(),
      makeTransactionRow({ id: "txn-100" }),
    ] as never);

    const { outcomes } = await reconcileAcceptedCandidates(makeCtx());

    expect(outcomes[0]?.status).toBe("ambiguous");
    expect(outcomes[0]?.matchCount).toBe(2);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("skips candidates without account_id or amount_minor", async () => {
    const candidate = makeAcceptedUnlinkedCandidate({ account_id: null });
    mockListCandidatesBatch.mockResolvedValue([candidate] as never);

    const { outcomes } = await reconcileAcceptedCandidates(makeCtx());

    expect(outcomes[0]?.status).toBe("no_transaction_found");
    expect(mockListTransactions).not.toHaveBeenCalled();
  });

  it("filters out transfer-direction candidates", async () => {
    const candidate = makeAcceptedUnlinkedCandidate({ direction: "transfer" });
    mockListCandidatesBatch.mockResolvedValue([candidate] as never);

    const { outcomes } = await reconcileAcceptedCandidates(makeCtx());

    expect(outcomes[0]?.status).toBe("no_transaction_found");
    expect(mockListTransactions).not.toHaveBeenCalled();
  });

  it("does not match a transaction outside the ±10-minute window", async () => {
    const candidate = makeAcceptedUnlinkedCandidate({ updated_at: "2026-11-07T10:00:00Z" });
    mockListCandidatesBatch.mockResolvedValue([candidate] as never);
    // created_at is 15 minutes after updated_at — outside the window
    mockListTransactions.mockResolvedValue([
      makeTransactionRow({ created_at: "2026-11-07T10:15:00Z" }),
    ] as never);

    const { outcomes } = await reconcileAcceptedCandidates(makeCtx());

    expect(outcomes[0]?.status).toBe("no_transaction_found");
  });

  it("reports linked_write_failed when updateCaptureCandidate throws after matching", async () => {
    const candidate = makeAcceptedUnlinkedCandidate();
    mockListCandidatesBatch.mockResolvedValue([candidate] as never);
    mockListTransactions.mockResolvedValue([makeTransactionRow()] as never);
    mockUpdate.mockRejectedValue(new Error("link write failed") as never);

    const { outcomes } = await reconcileAcceptedCandidates(makeCtx());

    // Transaction was matched but link not persisted — not "linked"
    expect(outcomes[0]?.status).toBe("linked_write_failed");
    expect(outcomes[0]?.transactionId).toBe("txn-99");
  });

  it("reports transaction_already_linked when DB unique constraint fires (23505)", async () => {
    // DB partial unique index (Sprint 3) prevents cross-run duplicate links.
    // The 23505 violation must map to transaction_already_linked, not linked_write_failed.
    const candidate = makeAcceptedUnlinkedCandidate();
    mockListCandidatesBatch.mockResolvedValue([candidate] as never);
    mockListTransactions.mockResolvedValue([makeTransactionRow()] as never);
    const uniqueErr = Object.assign(new Error("unique violation"), { code: "23505" });
    mockUpdate.mockRejectedValue(uniqueErr as never);

    const { outcomes } = await reconcileAcceptedCandidates(makeCtx());

    expect(outcomes[0]?.status).toBe("transaction_already_linked");
    expect(outcomes[0]?.transactionId).toBe("txn-99");
  });

  it("fetches multiple pages when first batch fills (pagination)", async () => {
    // First batch: exactly 500 (BATCH_SIZE) → loop continues with offset 500.
    // Second batch: 1 → loop exits. truncated is always false.
    const batch1 = Array.from({ length: 500 }, (_, i) =>
      makeAcceptedUnlinkedCandidate({ id: `cand-${i}`, direction: "transfer" }),
    );
    const batch2 = [makeAcceptedUnlinkedCandidate({ id: "cand-last", direction: "transfer" })];
    mockListCandidatesBatch
      .mockResolvedValueOnce(batch1 as never)
      .mockResolvedValue(batch2 as never);

    const result = await reconcileAcceptedCandidates(makeCtx());

    expect(result.truncated).toBe(false);
    expect(result.outcomes).toHaveLength(501);
    expect(mockListCandidatesBatch).toHaveBeenCalledTimes(2);
    expect(mockListCandidatesBatch).toHaveBeenNthCalledWith(1, expect.anything(), "user-1", 0);
    expect(mockListCandidatesBatch).toHaveBeenNthCalledWith(2, expect.anything(), "user-1", 500);
    expect(mockListTransactions).not.toHaveBeenCalled();
  });

  it("Scenario C: second candidate gets transaction_already_linked when first already claimed the transaction in this run", async () => {
    // C1 and C2 have identical criteria; T1 matches both within the same run.
    // One-to-one enforcement: C1 wins the claim, C2 is blocked within this run.
    const c1 = makeAcceptedUnlinkedCandidate({ id: "cand-1" });
    const c2 = makeAcceptedUnlinkedCandidate({ id: "cand-2" });
    mockListCandidatesBatch.mockResolvedValue([c1, c2] as never);
    mockListTransactions.mockResolvedValue([makeTransactionRow({ id: "txn-shared" })] as never);
    mockUpdate.mockResolvedValue(c1 as never);

    const { outcomes } = await reconcileAcceptedCandidates(makeCtx());

    expect(outcomes).toHaveLength(2);
    expect(outcomes[0]?.status).toBe("linked");
    expect(outcomes[0]?.transactionId).toBe("txn-shared");
    // C2 blocked — same transaction already claimed by C1 in this run
    expect(outcomes[1]?.status).toBe("transaction_already_linked");
    expect(outcomes[1]?.transactionId).toBe("txn-shared");
    // Only one write: C1's link. C2 triggers no DB write.
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(mockPropose).not.toHaveBeenCalled();
    expect(mockConfirm).not.toHaveBeenCalled();
  });

  it("concurrent workers: failed write does not block subsequent candidate from claiming the same transaction", async () => {
    // If C1's write fails, the transaction is not added to the dedup set.
    // C2 (processed next in the same run) may successfully link to it.
    const c1 = makeAcceptedUnlinkedCandidate({ id: "cand-1" });
    const c2 = makeAcceptedUnlinkedCandidate({ id: "cand-2" });
    mockListCandidatesBatch.mockResolvedValue([c1, c2] as never);
    mockListTransactions.mockResolvedValue([makeTransactionRow({ id: "txn-shared" })] as never);
    mockUpdate
      .mockRejectedValueOnce(new Error("write failed") as never)
      .mockResolvedValue(c2 as never);

    const { outcomes } = await reconcileAcceptedCandidates(makeCtx());

    expect(outcomes[0]?.status).toBe("linked_write_failed");
    expect(outcomes[0]?.transactionId).toBe("txn-shared");
    // C2 succeeds — txn-shared not in dedup set after C1's failure
    expect(outcomes[1]?.status).toBe("linked");
    expect(outcomes[1]?.transactionId).toBe("txn-shared");
    expect(mockUpdate).toHaveBeenCalledTimes(2);
  });
});

// ---------------------------------------------------------------------------
// R3: editCaptureCandidate sets date_source when date is supplied
// ---------------------------------------------------------------------------

describe("editCaptureCandidate — R3 date provenance", () => {
  it("sets date_source to user_confirmed when occurredAt is provided", async () => {
    const candidate = makePendingCandidate();
    mockGetCandidate.mockResolvedValue(candidate as never);
    mockUpdate.mockResolvedValue({ ...candidate, date_source: "user_confirmed" } as never);

    const result = await editCaptureCandidate(makeCtx(), "cand-1", { occurredAt: "2026-11-01" });

    expect(result.ok).toBe(true);
    const patch = mockUpdate.mock.calls[0]?.[3] as UpdateCaptureCandidateInput;
    expect(patch.dateSource).toBe("user_confirmed");
  });

  it("does not set date_source when occurredAt is not provided", async () => {
    const candidate = makePendingCandidate();
    mockGetCandidate.mockResolvedValue(candidate as never);
    mockUpdate.mockResolvedValue(candidate as never);

    await editCaptureCandidate(makeCtx(), "cand-1", { merchant: "New name" });

    const patch = mockUpdate.mock.calls[0]?.[3] as UpdateCaptureCandidateInput;
    expect(patch.dateSource).toBeUndefined();
  });
});
