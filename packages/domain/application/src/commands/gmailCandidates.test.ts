import { describe, it, expect, vi, beforeEach } from "vitest";
import type { TypedSupabaseClient } from "@spencare/domain-infra";
import type { AuthContext } from "../types.js";

vi.mock("@spencare/domain-infra", () => ({
  callAcceptGmailCandidateAtomic: vi.fn(),
  getGmailCandidateByMessageKey: vi.fn(),
  insertGmailCandidateIfAbsent: vi.fn(),
  updatePendingGmailCandidate: vi.fn(),
  resolvePendingGmailCandidate: vi.fn(),
  listGmailCandidates: vi.fn(),
}));

import {
  callAcceptGmailCandidateAtomic,
  getGmailCandidateByMessageKey,
  insertGmailCandidateIfAbsent,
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
  vi.mocked(callAcceptGmailCandidateAtomic).mockResolvedValue({
    transaction: { id: "txn-1", user_id: "user-1" } as unknown as Record<string, unknown>,
    candidate: candidateRow({ review_status: "accepted", created_transaction_id: "txn-1" }),
  });
  vi.mocked(getGmailCandidateByMessageKey).mockResolvedValue(null);
  vi.mocked(insertGmailCandidateIfAbsent).mockResolvedValue({ inserted: true, row: candidateRow() });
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
    vi.mocked(callAcceptGmailCandidateAtomic).mockResolvedValue({
      transaction: mockTransaction as unknown as Record<string, unknown>,
      candidate: candidateRow({ review_status: "accepted", created_transaction_id: "txn-1" }),
    });
  });

  // ── Mock-based tests (supplementary) ──────────────────────────────────────
  // These tests verify the application-layer error mapping from PostgreSQL
  // exception codes to AcceptGmailCandidateResult values. They do not prove
  // the database-level atomicity guarantee (see supabase/tests/gmail_candidate_acceptance_atomic.sql).

  it("returns not_found when the DB function raises not_found", async () => {
    vi.mocked(callAcceptGmailCandidateAtomic).mockRejectedValue({ message: "not_found" });
    const result = await acceptGmailCandidate(makeAcceptCtx(), acceptInput);
    expect(result.status).toBe("not_found");
  });

  it("maps not_authorized to not_found — prevents information disclosure about cross-user candidates", async () => {
    // The DB function raises not_authorized when an authenticated caller supplies
    // a p_user_id different from their own auth.uid(). The application layer maps
    // this to not_found so callers cannot distinguish "doesn't exist" from
    // "exists but belongs to another user". Regression test for migration 20261221000005.
    vi.mocked(callAcceptGmailCandidateAtomic).mockRejectedValue({ message: "not_authorized" });
    const result = await acceptGmailCandidate(makeAcceptCtx(), acceptInput);
    expect(result.status).toBe("not_found");
  });

  it("returns not_acceptable when the candidate is already reviewed", async () => {
    vi.mocked(callAcceptGmailCandidateAtomic).mockRejectedValue({
      message: "already_reviewed",
      details: "rejected",
    });
    const result = await acceptGmailCandidate(makeAcceptCtx(), acceptInput);
    expect(result.status).toBe("not_acceptable");
    if (result.status === "not_acceptable") {
      expect(result.reason).toContain("rejected");
    }
  });

  it("returns not_acceptable for a transfer direction", async () => {
    vi.mocked(callAcceptGmailCandidateAtomic).mockRejectedValue({
      message: "direction_not_acceptable",
      details: "Transfer and repayment candidates must be added manually using the Add Transaction form.",
    });
    const result = await acceptGmailCandidate(makeAcceptCtx(), acceptInput);
    expect(result.status).toBe("not_acceptable");
    if (result.status === "not_acceptable") {
      expect(result.reason).toContain("Transfer");
    }
  });

  it("returns not_acceptable when the previously created transaction was deleted", async () => {
    vi.mocked(callAcceptGmailCandidateAtomic).mockRejectedValue({
      message: "already_accepted_no_transaction",
    });
    const result = await acceptGmailCandidate(makeAcceptCtx(), acceptInput);
    expect(result.status).toBe("not_acceptable");
    if (result.status === "not_acceptable") {
      expect(result.reason).toContain("no longer exists");
    }
  });

  it("returns create_failed for a business-validation error from create_transaction", async () => {
    vi.mocked(callAcceptGmailCandidateAtomic).mockRejectedValue({
      message: "account_not_eligible",
      code: "P0001",
    });
    const result = await acceptGmailCandidate(makeAcceptCtx(), acceptInput);
    expect(result.status).toBe("create_failed");
    if (result.status === "create_failed") {
      expect(result.message).toBe("account_not_eligible");
    }
  });

  it("returns create_failed for an invalid_amount error from create_transaction", async () => {
    vi.mocked(callAcceptGmailCandidateAtomic).mockRejectedValue({
      message: "invalid_amount",
      code: "P0001",
    });
    const result = await acceptGmailCandidate(makeAcceptCtx(), acceptInput);
    expect(result.status).toBe("create_failed");
  });

  it("returns created with transaction and candidate on success", async () => {
    const result = await acceptGmailCandidate(makeAcceptCtx(), acceptInput);
    expect(result.status).toBe("created");
    if (result.status === "created") {
      expect(result.transaction).toMatchObject({ id: "txn-1", user_id: "user-1" });
      expect(result.candidate.review_status).toBe("accepted");
      expect(result.candidate.created_transaction_id).toBe("txn-1");
    }
    expect(callAcceptGmailCandidateAtomic).toHaveBeenCalledWith(
      expect.anything(),
      "user-1",
      {
        candidateId: "cand-1",
        accountId: "acct-1",
        categoryId: "cat-1",
        amountMinor: 2000,
        occurredAt: "2026-12-11",
        merchant: "Asrin Store",
        description: undefined,
      },
    );
  });

  it("passes null merchant and description when omitted", async () => {
    const inputNoMerchant = { ...acceptInput, merchant: undefined, description: undefined };
    await acceptGmailCandidate(makeAcceptCtx(), inputNoMerchant);
    expect(callAcceptGmailCandidateAtomic).toHaveBeenCalledWith(
      expect.anything(),
      "user-1",
      expect.objectContaining({ merchant: undefined, description: undefined }),
    );
  });

  it("delegates entirely to the atomic DB function — no separate createTransaction or candidate fetch", async () => {
    // The application layer must NOT call create_transaction or fetch the candidate
    // row separately. All logic is in the DB function.
    await acceptGmailCandidate(makeAcceptCtx(), acceptInput);
    // callAcceptGmailCandidateAtomic should be the ONLY infra call
    expect(callAcceptGmailCandidateAtomic).toHaveBeenCalledOnce();
    // No separate resolvePendingGmailCandidate call
    expect(resolvePendingGmailCandidate).not.toHaveBeenCalled();
  });

  it("concurrent simulation: two simultaneous requests both delegate to the atomic DB function", async () => {
    // The application layer does not implement its own lock. Both requests call
    // callAcceptGmailCandidateAtomic. The DB function (not tested here) serializes them.
    // Mock: first call succeeds, second call returns not_found (DB already accepted).
    let count = 0;
    vi.mocked(callAcceptGmailCandidateAtomic).mockImplementation(async () => {
      count++;
      if (count === 1) {
        return {
          transaction: mockTransaction as unknown as Record<string, unknown>,
          candidate: candidateRow({ review_status: "accepted", created_transaction_id: "txn-1" }),
        };
      }
      // Simulate: second concurrent call gets 'already_reviewed' from the DB
      throw { message: "already_reviewed", details: "accepted" };
    });

    const ctx = makeAcceptCtx();
    const [r1, r2] = await Promise.all([
      acceptGmailCandidate(ctx, acceptInput),
      acceptGmailCandidate(ctx, acceptInput),
    ]);

    // One request succeeded; the other received not_acceptable (already reviewed).
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual(["created", "not_acceptable"]);
    // Both went through the atomic DB function — no application-level serialization.
    expect(callAcceptGmailCandidateAtomic).toHaveBeenCalledTimes(2);
  });
});
