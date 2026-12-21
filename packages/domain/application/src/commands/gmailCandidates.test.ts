import { describe, it, expect, vi, beforeEach } from "vitest";
import type { TypedSupabaseClient } from "@spencare/domain-infra";
import type { AuthContext } from "../types.js";

vi.mock("@spencare/domain-infra", () => ({
  claimGmailCandidateAcceptance: vi.fn(),
  getGmailCandidateByMessageKey: vi.fn(),
  getTransaction: vi.fn(),
  insertGmailCandidateIfAbsent: vi.fn(),
  releaseGmailCandidateAcceptanceLock: vi.fn(),
  updatePendingGmailCandidate: vi.fn(),
  resolvePendingGmailCandidate: vi.fn(),
  listGmailCandidates: vi.fn(),
}));

vi.mock("./transactions.js", () => ({
  createTransaction: {
    name: "createTransaction",
    consequential: true,
    execute: vi.fn(),
  },
}));

import {
  claimGmailCandidateAcceptance,
  getGmailCandidateByMessageKey,
  getTransaction,
  insertGmailCandidateIfAbsent,
  releaseGmailCandidateAcceptanceLock,
  updatePendingGmailCandidate,
  resolvePendingGmailCandidate,
  type GmailCandidateRow,
} from "@spencare/domain-infra";
import {
  persistGmailCandidate,
  processGmailMessageForCandidates,
  rejectGmailCandidate,
  acceptGmailCandidate,
  mapEventToCandidateType,
  mapEventToDirection,
  isAllowedGmailCandidateTransition,
} from "./gmailCandidates.js";
import { createTransaction } from "./transactions.js";
import { extractFinancialEmail } from "@spencare/domain-core";

interface AccountRow {
  id: string;
  name: string;
  type: string;
  currency: string;
}

function makeCtx(accounts: AccountRow[] = []): AuthContext {
  const chain: Record<string, unknown> = {};
  const noop = () => chain;
  for (const method of ["select", "eq", "is", "in", "order", "limit"]) chain[method] = vi.fn(noop);
  chain.from = vi.fn(noop);
  chain.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
    Promise.resolve({ data: accounts, error: null }).then(resolve, reject);
  return {
    userId: "user-1",
    email: "user@example.com",
    supabase: { from: vi.fn(() => chain) } as unknown as TypedSupabaseClient,
    serviceRoleSupabase: {} as TypedSupabaseClient,
  };
}

function candidateRow(overrides: Partial<GmailCandidateRow> = {}): GmailCandidateRow {
  return {
    id: "cand-1",
    user_id: "user-1",
    gmail_message_id: "fixture-hdfc-upi-debit",
    gmail_thread_id: "fixture-thread",
    gmail_attachment_id: "",
    sender: "hdfcbank.com",
    received_at: "2026-12-11T14:57:00+05:30",
    extracted_at: "2026-12-20T00:00:00Z",
    parser_version: "gmailEmail@1.0.0",
    candidate_type: "transaction",
    direction: null,
    account_id: null,
    normalized_amount_minor: 2000,
    currency: "INR",
    normalized_date: "2026-12-11",
    normalized_merchant: "asrin store",
    reference_id: "123456789012",
    confidence_score: 0.78,
    account_match_required: true,
    extraction_warnings: {},
    review_status: "pending",
    created_transaction_id: null,
    duplicate_of_transaction_id: null,
    acceptance_locked_at: null,
    created_at: "2026-12-20T00:00:00Z",
    updated_at: "2026-12-20T00:00:00Z",
    ...overrides,
  };
}

const HDFC_EVIDENCE = {
  messageId: "fixture-hdfc-upi-debit",
  threadId: "fixture-thread",
  senderAddress: "alerts@hdfcbank.com",
  subject: "Debit alert: UPI transaction",
  receivedAt: "2026-12-11T14:57:00+05:30",
  bodyText: [
    "Dear Customer,",
    "Rs.20.00 debited from your account ending 8584 on 11 December 2026.",
    "Paid to Asrin Store (VPA asrin.store@ybl).",
    "UPI transaction reference: 123456789012.",
  ].join("\n"),
};

const IDFC_EVIDENCE = {
  messageId: "fixture-idfc",
  senderAddress: "no-reply@idfcfirstbank.com",
  subject: "Debit alert your IDFC FIRST Bank credit card",
  receivedAt: "2026-12-01T19:44:00+05:30",
  bodyText: [
    "Your transaction of INR 85.00 on your IDFC FIRST Bank credit card ending 2168 was successful.",
    "Merchant: DM Z1QF5ZZUR",
    "Transaction date: 01 Dec 2026 at 7:44 PM.",
    "Available credit limit: INR 14,019.20.",
  ].join("\n"),
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(claimGmailCandidateAcceptance).mockResolvedValue(candidateRow());
  vi.mocked(getGmailCandidateByMessageKey).mockResolvedValue(null);
  vi.mocked(getTransaction).mockResolvedValue(null);
  vi.mocked(insertGmailCandidateIfAbsent).mockResolvedValue({ inserted: true, row: candidateRow() });
  vi.mocked(releaseGmailCandidateAcceptanceLock).mockResolvedValue(undefined);
  vi.mocked(updatePendingGmailCandidate).mockResolvedValue(candidateRow());
  vi.mocked(resolvePendingGmailCandidate).mockResolvedValue(candidateRow({ review_status: "rejected" }));
});

describe("persistGmailCandidate", () => {
  it("persists an extraction as an unconfirmed transaction candidate with provenance", async () => {
    const extraction = extractFinancialEmail(HDFC_EVIDENCE);
    const result = await persistGmailCandidate(makeCtx(), {
      extraction,
      receivedAt: HDFC_EVIDENCE.receivedAt,
    });

    expect(result.status).toBe("inserted");
    const input = vi.mocked(insertGmailCandidateIfAbsent).mock.calls[0]![1];
    expect(input.userId).toBe("user-1");
    expect(input.gmailMessageId).toBe("fixture-hdfc-upi-debit");
    expect(input.gmailAttachmentId).toBe("");
    expect(input.candidateType).toBe("transaction");
    expect(input.normalizedAmountMinor).toBe(2000);
    expect(input.currency).toBe("INR");
    expect(input.normalizedDate).toBe("2026-12-11");
    expect(input.referenceId).toBe("123456789012");
    expect(input.senderDomain).toBe("hdfcbank.com");
    // A UPI debit has no proven purpose: direction must stay unresolved.
    expect(input.direction).toBeNull();
    // No account registered: ambiguity preserved.
    expect(input.accountId).toBeNull();
    expect(input.accountMatchRequired).toBe(true);
    // Extraction provenance lives in the warnings JSON.
    expect(input.extractionWarnings).toMatchObject({
      templateId: "hdfc-bank-upi-debit",
      eventType: "upi_payment",
    });
  });

  it("never stores the raw body or subject", async () => {
    const extraction = extractFinancialEmail(HDFC_EVIDENCE);
    await persistGmailCandidate(makeCtx(), { extraction, receivedAt: HDFC_EVIDENCE.receivedAt });
    const input = vi.mocked(insertGmailCandidateIfAbsent).mock.calls[0]![1];
    const serialized = JSON.stringify(input);
    expect(serialized).not.toContain("Dear Customer");
    expect(serialized).not.toContain("Debit alert: UPI transaction");
    expect(serialized).not.toContain("encrypted_refresh_token");
  });

  it("maps a credit-card purchase to expense and a repayment to transfer", () => {
    expect(mapEventToDirection("credit_card_purchase")).toBe("expense");
    expect(mapEventToDirection("card_purchase")).toBe("expense");
    expect(mapEventToDirection("credit_card_repayment")).toBe("transfer");
    expect(mapEventToDirection("neft_transfer")).toBe("transfer");
    expect(mapEventToDirection("atm_withdrawal")).toBe("transfer");
    // Never assume income/expense from a bare bank movement or refund.
    expect(mapEventToDirection("bank_debit")).toBeNull();
    expect(mapEventToDirection("upi_payment")).toBeNull();
    expect(mapEventToDirection("bank_credit")).toBeNull();
    expect(mapEventToDirection("refund")).toBeNull();
    expect(mapEventToDirection("reversal")).toBeNull();
    expect(mapEventToDirection("failed_payment")).toBeNull();
  });

  it("maps event types to schema candidate types", () => {
    expect(mapEventToCandidateType("upi_payment")).toBe("transaction");
    expect(mapEventToCandidateType("credit_card_purchase")).toBe("transaction");
    expect(mapEventToCandidateType("statement_notification")).toBe("statement");
    expect(mapEventToCandidateType("failed_payment")).toBe("other");
    expect(mapEventToCandidateType("balance_notification")).toBe("other");
    expect(mapEventToCandidateType("bill_reminder")).toBe("other");
    expect(mapEventToCandidateType("non_financial")).toBeNull();
  });

  it("assigns a unique compatible account by suffix", async () => {
    const extraction = extractFinancialEmail(HDFC_EVIDENCE);
    await persistGmailCandidate(
      makeCtx([
        { id: "acc-1", name: "HDFC Bank (•••• 8584)", type: "bank", currency: "INR" },
        { id: "acc-2", name: "Other Bank (•••• 9999)", type: "bank", currency: "INR" },
      ]),
      { extraction, receivedAt: HDFC_EVIDENCE.receivedAt },
    );
    const input = vi.mocked(insertGmailCandidateIfAbsent).mock.calls[0]![1];
    expect(input.accountId).toBe("acc-1");
    expect(input.accountMatchRequired).toBe(false);
  });

  it("keeps an ambiguous suffix unresolved instead of guessing", async () => {
    const extraction = extractFinancialEmail(HDFC_EVIDENCE);
    await persistGmailCandidate(
      makeCtx([
        { id: "acc-1", name: "HDFC Bank (•••• 8584)", type: "bank", currency: "INR" },
        { id: "acc-2", name: "HDFC Savings (•••• 8584)", type: "bank", currency: "INR" },
      ]),
      { extraction, receivedAt: HDFC_EVIDENCE.receivedAt },
    );
    const input = vi.mocked(insertGmailCandidateIfAbsent).mock.calls[0]![1];
    expect(input.accountId).toBeNull();
    expect(input.accountMatchRequired).toBe(true);
  });

  it("does not match a credit-card suffix to a bank account", async () => {
    const extraction = extractFinancialEmail(IDFC_EVIDENCE);
    await persistGmailCandidate(
      makeCtx([
        { id: "bank-1", name: "IDFC Bank (•••• 2168)", type: "bank", currency: "INR" },
        { id: "card-1", name: "IDFC Card (•••• 2168)", type: "credit_card", currency: "INR" },
      ]),
      { extraction, receivedAt: IDFC_EVIDENCE.receivedAt },
    );
    const input = vi.mocked(insertGmailCandidateIfAbsent).mock.calls[0]![1];
    expect(input.accountId).toBe("card-1");
    expect(input.direction).toBe("expense");
  });

  it("skips non-financial content", async () => {
    const extraction = extractFinancialEmail({
      messageId: "m",
      senderAddress: "offers@example.test",
      subject: "Sale",
      receivedAt: "2026-12-20T00:00:00Z",
      bodyText: "Big discount. Apply now for a limited period offer!",
    });
    const result = await persistGmailCandidate(makeCtx(), { extraction, receivedAt: "2026-12-20T00:00:00Z" });
    expect(result.status).toBe("skipped");
    expect(insertGmailCandidateIfAbsent).not.toHaveBeenCalled();
  });

  it("updates an existing pending candidate with improved evidence", async () => {
    vi.mocked(insertGmailCandidateIfAbsent).mockResolvedValue({
      inserted: false,
      row: candidateRow({ review_status: "pending" }),
    });
    const extraction = extractFinancialEmail(HDFC_EVIDENCE);
    const result = await persistGmailCandidate(makeCtx(), { extraction, receivedAt: HDFC_EVIDENCE.receivedAt });
    expect(result.status).toBe("updated_pending");
    expect(updatePendingGmailCandidate).toHaveBeenCalledWith(
      expect.anything(), "user-1", "cand-1", expect.objectContaining({ confidenceScore: expect.any(Number) }),
    );
  });

  it("never overwrites a reviewed candidate", async () => {
    vi.mocked(insertGmailCandidateIfAbsent).mockResolvedValue({
      inserted: false,
      row: candidateRow({ review_status: "rejected" }),
    });
    const extraction = extractFinancialEmail(HDFC_EVIDENCE);
    const result = await persistGmailCandidate(makeCtx(), { extraction, receivedAt: HDFC_EVIDENCE.receivedAt });
    expect(result.status).toBe("existing_reviewed");
    expect(updatePendingGmailCandidate).not.toHaveBeenCalled();
  });

  it("preserves the reviewed row when an update races a review decision", async () => {
    vi.mocked(insertGmailCandidateIfAbsent).mockResolvedValue({
      inserted: false,
      row: candidateRow({ review_status: "pending" }),
    });
    vi.mocked(updatePendingGmailCandidate).mockResolvedValue(null);
    vi.mocked(getGmailCandidateByMessageKey).mockResolvedValue(
      candidateRow({ review_status: "rejected" }),
    );
    const extraction = extractFinancialEmail(HDFC_EVIDENCE);
    const result = await persistGmailCandidate(makeCtx(), { extraction, receivedAt: HDFC_EVIDENCE.receivedAt });
    expect(result.status).toBe("existing_reviewed");
    if (result.status === "existing_reviewed") {
      // The returned row is the current reviewed state, not the stale pending snapshot.
      expect(result.candidate.review_status).toBe("rejected");
    }
  });

  it("does not assign an account when the instrument type is unknown", async () => {
    const extraction = extractFinancialEmail({
      messageId: "fixture-unknown-instrument",
      senderAddress: "alerts@example-bank.test",
      subject: "Alert",
      receivedAt: "2026-12-19T10:00:00+05:30",
      bodyText: "Your card ending 9999 was charged Rs.50.00 on 19 Dec 2026.",
    });
    await persistGmailCandidate(
      makeCtx([{ id: "inv-1", name: "Investment (•••• 9999)", type: "investment", currency: "INR" }]),
      { extraction, receivedAt: "2026-12-19T10:00:00+05:30" },
    );
    const input = vi.mocked(insertGmailCandidateIfAbsent).mock.calls[0]![1];
    expect(input.accountId).toBeNull();
    expect(input.accountMatchRequired).toBe(true);
  });

  it("does not assign a completed direction to a pending event", () => {
    expect(mapEventToDirection("credit_card_repayment", "pending")).toBeNull();
    expect(mapEventToDirection("credit_card_repayment", "successful")).toBe("transfer");
  });

  it("serializes the account snapshot without bigint values", async () => {
    const extraction = extractFinancialEmail(IDFC_EVIDENCE);
    await persistGmailCandidate(makeCtx(), { extraction, receivedAt: IDFC_EVIDENCE.receivedAt });
    const warnings = vi.mocked(insertGmailCandidateIfAbsent).mock.calls[0]![1].extractionWarnings as {
      accountSnapshot?: { amount?: { minorUnits?: unknown } };
    };
    expect(typeof warnings.accountSnapshot?.amount?.minorUnits).toBe("string");
    expect(warnings.accountSnapshot?.amount?.minorUnits).toBe("1401920");
  });

  it("scopes every write to the authenticated user", async () => {
    const extraction = extractFinancialEmail(HDFC_EVIDENCE);
    await persistGmailCandidate(makeCtx(), { extraction, receivedAt: HDFC_EVIDENCE.receivedAt });
    expect(vi.mocked(insertGmailCandidateIfAbsent).mock.calls[0]![1].userId).toBe("user-1");
  });

  it("rejects amounts beyond Number.MAX_SAFE_INTEGER", async () => {
    const extraction = extractFinancialEmail(HDFC_EVIDENCE);
    const huge = {
      ...extraction,
      amount: { kind: "present" as const, value: { minorUnits: 9007199254740993n, currency: "INR" } },
    };
    const result = await persistGmailCandidate(makeCtx(), { extraction: huge, receivedAt: HDFC_EVIDENCE.receivedAt });
    expect(result.status).toBe("skipped");
    expect(insertGmailCandidateIfAbsent).not.toHaveBeenCalled();
  });
});

describe("processGmailMessageForCandidates", () => {
  it("extracts and persists in one deterministic step", async () => {
    const result = await processGmailMessageForCandidates(makeCtx(), HDFC_EVIDENCE);
    expect(result.status).toBe("inserted");
    const input = vi.mocked(insertGmailCandidateIfAbsent).mock.calls[0]![1];
    expect(input.gmailMessageId).toBe(HDFC_EVIDENCE.messageId);
    expect(input.normalizedAmountMinor).toBe(2000);
  });
});

describe("candidate lifecycle", () => {
  it("allows only pending -> terminal transitions", () => {
    expect(isAllowedGmailCandidateTransition("pending", "rejected")).toBe(true);
    expect(isAllowedGmailCandidateTransition("pending", "accepted")).toBe(true);
    expect(isAllowedGmailCandidateTransition("pending", "edited")).toBe(true);
    expect(isAllowedGmailCandidateTransition("pending", "matched_existing")).toBe(true);
    expect(isAllowedGmailCandidateTransition("pending", "pending")).toBe(false);
    expect(isAllowedGmailCandidateTransition("rejected", "pending")).toBe(false);
    expect(isAllowedGmailCandidateTransition("accepted", "edited")).toBe(false);
    expect(isAllowedGmailCandidateTransition("matched_existing", "pending")).toBe(false);
  });

  it("rejects a pending candidate through the owner-scoped repo", async () => {
    const row = await rejectGmailCandidate(makeCtx(), "cand-1");
    expect(row?.review_status).toBe("rejected");
    expect(resolvePendingGmailCandidate).toHaveBeenCalledWith(
      expect.anything(), "user-1", "cand-1", "rejected",
    );
  });
});

describe("acceptGmailCandidate", () => {
  function makeAcceptCtx(fetchRows: Partial<GmailCandidateRow>[] = []): AuthContext {
    const chain: Record<string, unknown> = {};
    const noop = () => chain;
    for (const method of ["select", "eq", "is", "in", "order", "limit"]) chain[method] = vi.fn(noop);
    chain.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
      Promise.resolve({ data: fetchRows, error: null }).then(resolve, reject);
    const svcChain: Record<string, unknown> = {};
    const svcNoop = () => svcChain;
    for (const method of ["select", "eq", "is", "in", "order", "limit"]) svcChain[method] = vi.fn(svcNoop);
    svcChain.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
      Promise.resolve({ data: fetchRows, error: null }).then(resolve, reject);
    return {
      userId: "user-1",
      email: "user@example.com",
      supabase: { from: vi.fn(() => chain) } as unknown as TypedSupabaseClient,
      serviceRoleSupabase: { from: vi.fn(() => svcChain) } as unknown as TypedSupabaseClient,
    };
  }

  const acceptInput = {
    candidateId: "cand-1",
    accountId: "acct-1",
    categoryId: "cat-1",
    amountMinor: 2000,
    occurredAt: "2026-12-11",
    merchant: "Asrin Store",
  };

  const mockTransaction = {
    id: "txn-1",
    user_id: "user-1",
    type: "expense" as const,
    amount_minor: 2000,
  };

  beforeEach(() => {
    vi.mocked(claimGmailCandidateAcceptance).mockResolvedValue(candidateRow());
    vi.mocked(createTransaction.execute).mockResolvedValue({ ok: true, value: mockTransaction as never });
    vi.mocked(resolvePendingGmailCandidate).mockResolvedValue(
      candidateRow({ review_status: "accepted", created_transaction_id: "txn-1" }),
    );
  });

  it("returns not_found for a missing candidate", async () => {
    const result = await acceptGmailCandidate(makeAcceptCtx([]), acceptInput);
    expect(result.status).toBe("not_found");
    expect(createTransaction.execute).not.toHaveBeenCalled();
  });

  it("returns not_acceptable for an already-reviewed candidate", async () => {
    const result = await acceptGmailCandidate(
      makeAcceptCtx([{ id: "cand-1", user_id: "user-1", review_status: "rejected", direction: "expense" }]),
      acceptInput,
    );
    expect(result.status).toBe("not_acceptable");
    expect(createTransaction.execute).not.toHaveBeenCalled();
  });

  it("returns not_acceptable for a transfer candidate", async () => {
    const result = await acceptGmailCandidate(
      makeAcceptCtx([{ id: "cand-1", user_id: "user-1", review_status: "pending", direction: "transfer" }]),
      acceptInput,
    );
    expect(result.status).toBe("not_acceptable");
    expect(createTransaction.execute).not.toHaveBeenCalled();
  });

  it("returns not_acceptable for a null-direction candidate", async () => {
    const result = await acceptGmailCandidate(
      makeAcceptCtx([{ id: "cand-1", user_id: "user-1", review_status: "pending", direction: null }]),
      acceptInput,
    );
    expect(result.status).toBe("not_acceptable");
    expect(createTransaction.execute).not.toHaveBeenCalled();
  });

  it("creates a transaction and resolves the candidate for an expense", async () => {
    const result = await acceptGmailCandidate(
      makeAcceptCtx([{ id: "cand-1", user_id: "user-1", review_status: "pending", direction: "expense" }]),
      acceptInput,
    );
    expect(result.status).toBe("created");
    if (result.status === "created") {
      expect(result.transaction.id).toBe("txn-1");
      expect(result.candidate.review_status).toBe("accepted");
    }
    expect(createTransaction.execute).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ kind: "expense", accountId: "acct-1", amountMinor: 2000 }),
    );
    expect(resolvePendingGmailCandidate).toHaveBeenCalledWith(
      expect.anything(), "user-1", "cand-1", "accepted", { createdTransactionId: "txn-1" },
    );
  });

  it("creates a transaction for an income candidate", async () => {
    const result = await acceptGmailCandidate(
      makeAcceptCtx([{ id: "cand-1", user_id: "user-1", review_status: "pending", direction: "income" }]),
      { ...acceptInput },
    );
    expect(result.status).toBe("created");
    expect(createTransaction.execute).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ kind: "income" }),
    );
  });

  it("returns create_failed when the transaction command fails", async () => {
    vi.mocked(createTransaction.execute).mockResolvedValue({
      ok: false,
      error: { code: "create_failed", message: "DB error" },
    });
    const result = await acceptGmailCandidate(
      makeAcceptCtx([{ id: "cand-1", user_id: "user-1", review_status: "pending", direction: "expense" }]),
      acceptInput,
    );
    expect(result.status).toBe("create_failed");
    expect(resolvePendingGmailCandidate).not.toHaveBeenCalled();
  });

  // ── Idempotency tests ──────────────────────────────────────────────────────

  it("recovers a partial failure: reuses the existing transaction when created_transaction_id is already set", async () => {
    // Simulate: transaction was created, status update failed → candidate still pending with created_transaction_id set.
    vi.mocked(getTransaction).mockResolvedValue(mockTransaction as never);
    vi.mocked(resolvePendingGmailCandidate).mockResolvedValue(
      candidateRow({ review_status: "accepted", created_transaction_id: "txn-1" }),
    );

    const result = await acceptGmailCandidate(
      makeAcceptCtx([{
        id: "cand-1",
        user_id: "user-1",
        review_status: "pending",
        direction: "expense",
        created_transaction_id: "txn-1",
      }]),
      acceptInput,
    );

    expect(result.status).toBe("created");
    if (result.status === "created") {
      expect(result.transaction.id).toBe("txn-1");
    }
    // Must NOT create a new transaction.
    expect(createTransaction.execute).not.toHaveBeenCalled();
    // Must re-attempt the status update with the existing transaction ID.
    expect(resolvePendingGmailCandidate).toHaveBeenCalledWith(
      expect.anything(), "user-1", "cand-1", "accepted", { createdTransactionId: "txn-1" },
    );
  });

  it("recovery: returns not_acceptable when the previously created transaction was deleted", async () => {
    // The transaction was created, then soft-deleted or hard-deleted before retry.
    vi.mocked(getTransaction).mockResolvedValue(null);

    const result = await acceptGmailCandidate(
      makeAcceptCtx([{
        id: "cand-1",
        user_id: "user-1",
        review_status: "pending",
        direction: "expense",
        created_transaction_id: "txn-deleted",
      }]),
      acceptInput,
    );

    expect(result.status).toBe("not_acceptable");
    expect(createTransaction.execute).not.toHaveBeenCalled();
  });

  it("recovery: returns created when a concurrent call already resolved the candidate during retry", async () => {
    // resolvePendingGmailCandidate returns null → another call already accepted it.
    vi.mocked(getTransaction).mockResolvedValue(mockTransaction as never);
    vi.mocked(resolvePendingGmailCandidate).mockResolvedValue(null);

    const result = await acceptGmailCandidate(
      makeAcceptCtx([{
        id: "cand-1",
        user_id: "user-1",
        review_status: "pending",
        direction: "expense",
        created_transaction_id: "txn-1",
      }]),
      acceptInput,
    );

    expect(result.status).toBe("created");
    if (result.status === "created") {
      expect(result.transaction.id).toBe("txn-1");
    }
    expect(createTransaction.execute).not.toHaveBeenCalled();
  });

  it("normal path: does not call getTransaction when created_transaction_id is null", async () => {
    const result = await acceptGmailCandidate(
      makeAcceptCtx([{
        id: "cand-1",
        user_id: "user-1",
        review_status: "pending",
        direction: "expense",
        created_transaction_id: null,
      }]),
      acceptInput,
    );

    expect(result.status).toBe("created");
    expect(getTransaction).not.toHaveBeenCalled();
    expect(createTransaction.execute).toHaveBeenCalledOnce();
  });

  it("recovery is scoped to the authenticated user: cross-user candidate returns not_found regardless of created_transaction_id", async () => {
    // The serviceRoleSupabase query uses .eq("user_id", ctx.userId) so a different user's
    // candidate returns no rows — not_found before the idempotency branch is reached.
    const result = await acceptGmailCandidate(
      makeAcceptCtx([]), // empty: ownership check scoped via .eq("user_id", …) returns nothing
      { ...acceptInput, candidateId: "other-users-candidate" },
    );

    expect(result.status).toBe("not_found");
    expect(getTransaction).not.toHaveBeenCalled();
    expect(createTransaction.execute).not.toHaveBeenCalled();
  });

  // ── Concurrency guard tests ────────────────────────────────────────────────

  it("claims the acceptance lock before calling createTransaction", async () => {
    const callOrder: string[] = [];
    vi.mocked(claimGmailCandidateAcceptance).mockImplementation(async () => {
      callOrder.push("claim");
      return candidateRow();
    });
    vi.mocked(createTransaction.execute).mockImplementation(async () => {
      callOrder.push("createTransaction");
      return { ok: true as const, value: mockTransaction as never };
    });

    await acceptGmailCandidate(
      makeAcceptCtx([{ id: "cand-1", user_id: "user-1", review_status: "pending", direction: "expense", created_transaction_id: null }]),
      acceptInput,
    );

    expect(callOrder).toEqual(["claim", "createTransaction"]);
  });

  it("returns not_acceptable without creating a transaction when the claim is held by a concurrent request", async () => {
    vi.mocked(claimGmailCandidateAcceptance).mockResolvedValue(null);

    const result = await acceptGmailCandidate(
      makeAcceptCtx([{ id: "cand-1", user_id: "user-1", review_status: "pending", direction: "expense", created_transaction_id: null }]),
      acceptInput,
    );

    expect(result.status).toBe("not_acceptable");
    expect(createTransaction.execute).not.toHaveBeenCalled();
  });

  it("releases the lock when transaction creation fails so the user can retry", async () => {
    vi.mocked(createTransaction.execute).mockResolvedValue({
      ok: false,
      error: { code: "create_failed", message: "DB error" },
    });

    const result = await acceptGmailCandidate(
      makeAcceptCtx([{ id: "cand-1", user_id: "user-1", review_status: "pending", direction: "expense", created_transaction_id: null }]),
      acceptInput,
    );

    expect(result.status).toBe("create_failed");
    expect(releaseGmailCandidateAcceptanceLock).toHaveBeenCalledWith(
      expect.anything(), "user-1", "cand-1",
    );
  });

  it("does not release the lock when transaction creation succeeds", async () => {
    const result = await acceptGmailCandidate(
      makeAcceptCtx([{ id: "cand-1", user_id: "user-1", review_status: "pending", direction: "expense", created_transaction_id: null }]),
      acceptInput,
    );

    expect(result.status).toBe("created");
    expect(releaseGmailCandidateAcceptanceLock).not.toHaveBeenCalled();
  });

  it("concurrent simulation: exactly one of two simultaneous requests creates a transaction", async () => {
    // Simulate PostgreSQL row-level serialization: the first claim succeeds, the second returns null.
    let claimCount = 0;
    vi.mocked(claimGmailCandidateAcceptance).mockImplementation(async () => {
      claimCount++;
      return claimCount === 1 ? candidateRow() : null;
    });

    const pendingRow = { id: "cand-1", user_id: "user-1", review_status: "pending" as const, direction: "expense" as const, created_transaction_id: null };
    const ctx = makeAcceptCtx([pendingRow]);

    const [result1, result2] = await Promise.all([
      acceptGmailCandidate(ctx, acceptInput),
      acceptGmailCandidate(ctx, acceptInput),
    ]);

    // One request succeeds; the other returns not_acceptable (claim was held).
    const statuses = [result1.status, result2.status].sort();
    expect(statuses).toEqual(["created", "not_acceptable"]);

    // createTransaction.execute called exactly ONCE — no duplicate transaction.
    expect(createTransaction.execute).toHaveBeenCalledOnce();
  });

  it("concurrent simulation: multiple simultaneous requests — only the first creates a transaction", async () => {
    let claimCount = 0;
    vi.mocked(claimGmailCandidateAcceptance).mockImplementation(async () => {
      claimCount++;
      return claimCount === 1 ? candidateRow() : null;
    });

    const pendingRow = { id: "cand-1", user_id: "user-1", review_status: "pending" as const, direction: "expense" as const, created_transaction_id: null };
    const ctx = makeAcceptCtx([pendingRow]);

    const results = await Promise.all(
      Array.from({ length: 5 }, () => acceptGmailCandidate(ctx, acceptInput)),
    );

    expect(results.filter((r) => r.status === "created")).toHaveLength(1);
    expect(results.filter((r) => r.status === "not_acceptable")).toHaveLength(4);
    expect(createTransaction.execute).toHaveBeenCalledOnce();
  });
});
