import { describe, it, expect, vi, beforeEach } from "vitest";
import type { TypedSupabaseClient } from "@spencare/domain-infra";
import type { AuthContext } from "../types.js";

vi.mock("@spencare/domain-infra", () => ({
  callAcceptGmailCandidateAtomic: vi.fn(),
  findCandidatesWithMatchingIdentifiers: vi.fn().mockResolvedValue([]),
  getGmailCandidateById: vi.fn(),
  getGmailCandidateByMessageKey: vi.fn(),
  insertGmailCandidateIfAbsent: vi.fn(),
  updatePendingGmailCandidate: vi.fn(),
  resolvePendingGmailCandidate: vi.fn(),
  listGmailCandidates: vi.fn(),
  logSmartSaveCaptureFailure: vi.fn(),
}));
// Smart Save capture has its own tests; here only the call contract matters.
vi.mock("./smartSave.js", () => ({
  captureExpenseSmartSave: vi.fn(),
}));

import {
  callAcceptGmailCandidateAtomic,
  findCandidatesWithMatchingIdentifiers,
  getGmailCandidateById,
  getGmailCandidateByMessageKey,
  insertGmailCandidateIfAbsent,
  updatePendingGmailCandidate,
  resolvePendingGmailCandidate,
  logSmartSaveCaptureFailure,
  type GmailCandidateRow,
} from "@spencare/domain-infra";
import { captureExpenseSmartSave } from "./smartSave.js";
import {
  persistGmailCandidate,
  processGmailMessageForCandidates,
  rejectGmailCandidate,
  acceptGmailCandidate,
  classifyReferenceMatch,
  mapEventToCandidateType,
  mapEventToDirection,
  isAllowedGmailCandidateTransition,
} from "./gmailCandidates.js";
import { extractFinancialEmail, MAX_BODY_LENGTH } from "@spencare/domain-core";

interface AccountRow {
  id: string;
  name: string;
  type: string;
  currency: string;
  /** Structured identity (Phase A1/A5/B5). Matching keys off this, never off `name`. */
  last4?: string | null;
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
    reference_ids: [{ type: "upi_ref" as const, value: "123456789012" }],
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
  // Default: no reference identifiers → no duplicate check triggered.
  vi.mocked(getGmailCandidateById).mockResolvedValue(candidateRow({ reference_ids: [] }));
  vi.mocked(findCandidatesWithMatchingIdentifiers).mockResolvedValue([]);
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

  it("assigns a unique compatible account by structured last4, never by name", async () => {
    const extraction = extractFinancialEmail(HDFC_EVIDENCE);
    await persistGmailCandidate(
      makeCtx([
        // Deliberately named to NOT contain the suffix, proving the match is
        // keyed on the structured column, not a name heuristic.
        { id: "acc-1", name: "Primary Savings", type: "bank", currency: "INR", last4: "8584" },
        { id: "acc-2", name: "Other Bank", type: "bank", currency: "INR", last4: "9999" },
      ]),
      { extraction, receivedAt: HDFC_EVIDENCE.receivedAt },
    );
    const input = vi.mocked(insertGmailCandidateIfAbsent).mock.calls[0]![1];
    expect(input.accountId).toBe("acc-1");
    expect(input.accountMatchRequired).toBe(false);
  });

  it("[B5] does not fall back to the account display name when last4 is absent on an otherwise name-matching account", async () => {
    const extraction = extractFinancialEmail(HDFC_EVIDENCE);
    await persistGmailCandidate(
      makeCtx([
        // Name embeds the suffix, but the structured column is unset — must
        // never be treated as a wildcard/fallback match.
        { id: "acc-1", name: "HDFC Bank (•••• 8584)", type: "bank", currency: "INR", last4: null },
      ]),
      { extraction, receivedAt: HDFC_EVIDENCE.receivedAt },
    );
    const input = vi.mocked(insertGmailCandidateIfAbsent).mock.calls[0]![1];
    expect(input.accountId).toBeNull();
    expect(input.accountMatchRequired).toBe(true);
  });

  it("keeps an ambiguous suffix unresolved instead of guessing, including two accounts at the same institution", async () => {
    const extraction = extractFinancialEmail(HDFC_EVIDENCE);
    await persistGmailCandidate(
      makeCtx([
        { id: "acc-1", name: "HDFC Bank", type: "bank", currency: "INR", last4: "8584" },
        { id: "acc-2", name: "HDFC Savings", type: "bank", currency: "INR", last4: "8584" },
      ]),
      { extraction, receivedAt: HDFC_EVIDENCE.receivedAt },
    );
    const input = vi.mocked(insertGmailCandidateIfAbsent).mock.calls[0]![1];
    expect(input.accountId).toBeNull();
    expect(input.accountMatchRequired).toBe(true);
  });

  it("does not match a credit-card suffix to a bank account, even when both share the same last4", async () => {
    const extraction = extractFinancialEmail(IDFC_EVIDENCE);
    await persistGmailCandidate(
      makeCtx([
        { id: "bank-1", name: "IDFC Bank", type: "bank", currency: "INR", last4: "2168" },
        { id: "card-1", name: "IDFC Card", type: "credit_card", currency: "INR", last4: "2168" },
      ]),
      { extraction, receivedAt: IDFC_EVIDENCE.receivedAt },
    );
    const input = vi.mocked(insertGmailCandidateIfAbsent).mock.calls[0]![1];
    expect(input.accountId).toBe("card-1");
    expect(input.direction).toBe("expense");
  });

  // ── [QA gap 2] zero-match is also exercised for credit_card, not only for
  // bank_account (the existing default-empty-accounts case covers only the
  // bank_account branch of the shared `compatible.length === 1` check).
  it("[B5] a credit-card suffix with zero matching credit-card accounts routes to Review, not just zero accounts overall", async () => {
    const extraction = extractFinancialEmail(IDFC_EVIDENCE);
    await persistGmailCandidate(
      makeCtx([
        // A bank account coincidentally shares the last4, but is never
        // instrument-compatible with a credit_card suffix — this must not
        // be mistaken for a match, and no credit_card account exists.
        { id: "bank-1", name: "Unrelated Bank", type: "bank", currency: "INR", last4: "2168" },
      ]),
      { extraction, receivedAt: IDFC_EVIDENCE.receivedAt },
    );
    const input = vi.mocked(insertGmailCandidateIfAbsent).mock.calls[0]![1];
    expect(input.accountId).toBeNull();
    expect(input.accountMatchRequired).toBe(true);
  });

  it("[B5] distinguishes two credit cards from the same institution by last4 alone", async () => {
    const extraction = extractFinancialEmail(IDFC_EVIDENCE);
    await persistGmailCandidate(
      makeCtx([
        { id: "card-1", name: "IDFC FIRST Bank Card", type: "credit_card", currency: "INR", last4: "2168" },
        { id: "card-2", name: "IDFC FIRST Bank Card", type: "credit_card", currency: "INR", last4: "9999" },
      ]),
      { extraction, receivedAt: IDFC_EVIDENCE.receivedAt },
    );
    const input = vi.mocked(insertGmailCandidateIfAbsent).mock.calls[0]![1];
    expect(input.accountId).toBe("card-1");
    expect(input.accountMatchRequired).toBe(false);
  });

  it("[B5] the currency filter disambiguates two accounts that would otherwise share an identical type+last4 match", async () => {
    const extraction = extractFinancialEmail(HDFC_EVIDENCE);
    expect(extraction.amount.kind).toBe("present");
    if (extraction.amount.kind === "present") {
      expect(extraction.amount.value.currency).toBe("INR");
    }
    await persistGmailCandidate(
      makeCtx([
        // Same type and same last4 as the INR account below. Without the
        // currency filter this would be ambiguous (ties with acc-inr);
        // the filter must exclude it so the match stays unique.
        { id: "acc-usd", name: "HDFC Bank (US)", type: "bank", currency: "USD", last4: "8584" },
        { id: "acc-inr", name: "HDFC Bank (India)", type: "bank", currency: "INR", last4: "8584" },
      ]),
      { extraction, receivedAt: HDFC_EVIDENCE.receivedAt },
    );
    const input = vi.mocked(insertGmailCandidateIfAbsent).mock.calls[0]![1];
    expect(input.accountId).toBe("acc-inr");
    expect(input.accountMatchRequired).toBe(false);
  });

  it("[B5] a cash account is never instrument-compatible for a bank_account suffix, even with a matching last4", async () => {
    const extraction = extractFinancialEmail(HDFC_EVIDENCE);
    await persistGmailCandidate(
      makeCtx([
        { id: "cash-1", name: "Wallet Cash", type: "cash", currency: "INR", last4: "8584" },
      ]),
      { extraction, receivedAt: HDFC_EVIDENCE.receivedAt },
    );
    const input = vi.mocked(insertGmailCandidateIfAbsent).mock.calls[0]![1];
    expect(input.accountId).toBeNull();
    expect(input.accountMatchRequired).toBe(true);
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

  // Real UUIDs: acceptGmailCandidate validates ids exactly like createTransaction does.
  const CAND_ID = "d0000000-0000-4000-8000-000000000001";
  const ACCT_ID = "a0000000-0000-4000-8000-000000000001";
  const CAT_ID = "c0000000-0000-4000-8000-000000000001";

  const acceptInput = {
    candidateId: CAND_ID,
    accountId: ACCT_ID,
    categoryId: CAT_ID,
    amountMinor: 2000,
    occurredAt: "2026-12-11",
    merchant: "Asrin Store",
  };

  const mockTransaction = {
    id: "txn-1",
    user_id: "user-1",
    account_id: ACCT_ID,
    type: "expense" as const,
    amount_minor: 2000,
    currency: "INR",
  };

  beforeEach(() => {
    vi.mocked(callAcceptGmailCandidateAtomic).mockResolvedValue({
      transaction: mockTransaction as unknown as Record<string, unknown>,
      candidate: candidateRow({ review_status: "accepted", created_transaction_id: "txn-1" }),
    });
    vi.mocked(captureExpenseSmartSave).mockResolvedValue(null);
    vi.mocked(logSmartSaveCaptureFailure).mockResolvedValue(undefined);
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
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      vi.mocked(callAcceptGmailCandidateAtomic).mockRejectedValue({ message: "not_authorized" });
      const result = await acceptGmailCandidate(makeAcceptCtx(), acceptInput);
      expect(result.status).toBe("not_found");
    } finally {
      spy.mockRestore();
    }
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

  it("returns create_failed with a friendly sentence for a business-validation error from create_transaction", async () => {
    vi.mocked(callAcceptGmailCandidateAtomic).mockRejectedValue({
      message: "account_not_eligible",
      code: "P0001",
    });
    const result = await acceptGmailCandidate(makeAcceptCtx(), acceptInput);
    expect(result.status).toBe("create_failed");
    if (result.status === "create_failed") {
      // The raw database code is shown to nobody; it is mapped like createTransaction's errors.
      expect(result.message).toBe("That account can't be used for this transaction.");
      expect(result.message).not.toContain("account_not_eligible");
    }
  });

  it("maps invalid_amount and category errors from create_transaction to friendly sentences", async () => {
    vi.mocked(callAcceptGmailCandidateAtomic).mockRejectedValueOnce({ message: "invalid_amount", code: "P0001" });
    const amount = await acceptGmailCandidate(makeAcceptCtx(), acceptInput);
    expect(amount).toEqual({ status: "create_failed", message: "Enter a valid amount." });

    vi.mocked(callAcceptGmailCandidateAtomic).mockRejectedValueOnce({ message: "category_not_found", code: "P0001" });
    const category = await acceptGmailCandidate(makeAcceptCtx(), acceptInput);
    expect(category).toEqual({ status: "create_failed", message: "Choose a valid category." });
  });

  it("never shows unrecognised database text to the user, and logs it for operators", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      vi.mocked(callAcceptGmailCandidateAtomic).mockRejectedValue({
        message: 'duplicate key value violates unique constraint "transactions_pkey"',
        code: "23505",
        details: "Key (id)=(secret-row-id) already exists.",
      });
      const result = await acceptGmailCandidate(makeAcceptCtx(), acceptInput);
      expect(result).toEqual({ status: "create_failed", message: "Couldn't save this transaction. Try again." });
      expect(spy).toHaveBeenCalledTimes(1);
      const logged = JSON.stringify(spy.mock.calls[0]);
      expect(logged).toContain("23505");
      // details can carry row values: they are not logged.
      expect(logged).not.toContain("secret-row-id");
    } finally {
      spy.mockRestore();
    }
  });

  it("logs not_authorized for operators without any identifier, while still answering not_found", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      vi.mocked(callAcceptGmailCandidateAtomic).mockRejectedValue({ message: "not_authorized", code: "42501" });
      const result = await acceptGmailCandidate(makeAcceptCtx(), acceptInput);
      expect(result).toEqual({ status: "not_found" });
      expect(spy).toHaveBeenCalledTimes(1);
      const logged = JSON.stringify(spy.mock.calls[0]);
      expect(logged).toContain("not_authorized");
      expect(logged).not.toContain("user-1");
      expect(logged).not.toContain(CAND_ID);
    } finally {
      spy.mockRestore();
    }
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
        candidateId: CAND_ID,
        accountId: ACCT_ID,
        categoryId: CAT_ID,
        amountMinor: 2000,
        // A date-only value is normalized to IST midnight (same as createTransaction),
        // not left for the database to read in its own session time zone.
        occurredAt: "2026-12-11T00:00:00+05:30",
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

  // ── Validation parity with createTransaction ──────────────────────────────
  // The server action forwards client-controlled input, so the command validates
  // and normalizes it before the database function ever sees it.

  describe("input validation", () => {
    it.each([
      ["a non-UUID candidate id", { candidateId: "cand-1" }],
      ["a non-UUID account id", { accountId: "acct-1" }],
      ["a non-UUID category id", { categoryId: "cat-1" }],
      ["a zero amount", { amountMinor: 0 }],
      ["a negative amount", { amountMinor: -5 }],
      ["a fractional amount (minor units are integers)", { amountMinor: 20.5 }],
      ["an amount above the 1e12 ceiling", { amountMinor: 1_000_000_000_001 }],
      ["NaN as the amount", { amountMinor: Number.NaN }],
      ["an unparseable date", { occurredAt: "not a date" }],
      ["a merchant longer than 120 characters", { merchant: "m".repeat(121) }],
      ["a description longer than 500 characters", { description: "d".repeat(501) }],
    ])("rejects %s without touching the database", async (_label, patch) => {
      const result = await acceptGmailCandidate(makeAcceptCtx(), { ...acceptInput, ...patch });
      expect(result.status).toBe("create_failed");
      expect(callAcceptGmailCandidateAtomic).not.toHaveBeenCalled();
      expect(captureExpenseSmartSave).not.toHaveBeenCalled();
    });

    it("reports a readable validation message, not an exception", async () => {
      const result = await acceptGmailCandidate(makeAcceptCtx(), { ...acceptInput, amountMinor: 0 });
      expect(result).toEqual({ status: "create_failed", message: "Amount must be greater than zero." });
    });

    it("accepts an amount of exactly 1e12 minor units", async () => {
      const result = await acceptGmailCandidate(makeAcceptCtx(), { ...acceptInput, amountMinor: 1_000_000_000_000 });
      expect(result.status).toBe("created");
    });

    it("keeps a full timestamp (with its offset) exactly as supplied", async () => {
      await acceptGmailCandidate(makeAcceptCtx(), { ...acceptInput, occurredAt: "2026-12-11T23:45:10-05:00" });
      expect(callAcceptGmailCandidateAtomic).toHaveBeenCalledWith(
        expect.anything(),
        "user-1",
        expect.objectContaining({ occurredAt: "2026-12-11T23:45:10-05:00" }),
      );
    });

    it("trims merchant and description before they reach the database", async () => {
      await acceptGmailCandidate(makeAcceptCtx(), {
        ...acceptInput,
        merchant: "  Asrin Store  ",
        description: "  Dec groceries ",
      });
      expect(callAcceptGmailCandidateAtomic).toHaveBeenCalledWith(
        expect.anything(),
        "user-1",
        expect.objectContaining({ merchant: "Asrin Store", description: "Dec groceries" }),
      );
    });

    it("accepts the exact payload the review form sends when merchant and description are empty", async () => {
      // gmail-candidate-detail-sheet.tsx: merchant: values.merchant || null, description: values.description || null
      const uiPayload = {
        candidateId: CAND_ID,
        accountId: ACCT_ID,
        categoryId: CAT_ID,
        amountMinor: 2000,
        occurredAt: "2026-12-11",
        merchant: null,
        description: null,
      };
      const result = await acceptGmailCandidate(makeAcceptCtx(), uiPayload);
      expect(result.status).toBe("created");
      expect(callAcceptGmailCandidateAtomic).toHaveBeenCalledWith(
        expect.anything(),
        "user-1",
        expect.objectContaining({ merchant: null, description: null, occurredAt: "2026-12-11T00:00:00+05:30" }),
      );
    });

    it("always acts for the authenticated user, never for an id taken from the input", async () => {
      await acceptGmailCandidate(makeAcceptCtx(), { ...acceptInput, userId: "someone-else" } as never);
      const [, userId, payload] = vi.mocked(callAcceptGmailCandidateAtomic).mock.calls[0]!;
      expect(userId).toBe("user-1");
      expect(payload).not.toHaveProperty("userId");
    });
  });

  // ── Smart Save parity with createTransaction ──────────────────────────────

  describe("Smart Save capture", () => {
    it("captures Smart Save for an accepted expense, after the transaction is committed", async () => {
      const ctx = makeAcceptCtx();
      const result = await acceptGmailCandidate(ctx, acceptInput);
      expect(result.status).toBe("created");
      expect(captureExpenseSmartSave).toHaveBeenCalledTimes(1);
      expect(captureExpenseSmartSave).toHaveBeenCalledWith(ctx, "txn-1", ACCT_ID, 2000, "INR");
      const rpcOrder = vi.mocked(callAcceptGmailCandidateAtomic).mock.invocationCallOrder[0]!;
      const captureOrder = vi.mocked(captureExpenseSmartSave).mock.invocationCallOrder[0]!;
      expect(captureOrder).toBeGreaterThan(rpcOrder);
    });

    it("does not capture Smart Save for an accepted income", async () => {
      vi.mocked(callAcceptGmailCandidateAtomic).mockResolvedValue({
        transaction: { ...mockTransaction, type: "income" } as unknown as Record<string, unknown>,
        candidate: candidateRow({ review_status: "accepted", created_transaction_id: "txn-1" }),
      });
      const result = await acceptGmailCandidate(makeAcceptCtx(), acceptInput);
      expect(result.status).toBe("created");
      expect(captureExpenseSmartSave).not.toHaveBeenCalled();
    });

    it("never captures when the acceptance itself failed", async () => {
      vi.mocked(callAcceptGmailCandidateAtomic).mockRejectedValue({ message: "account_not_eligible" });
      await acceptGmailCandidate(makeAcceptCtx(), acceptInput);
      expect(captureExpenseSmartSave).not.toHaveBeenCalled();
    });

    it("still reports created when capture throws, and logs the failure for retry", async () => {
      vi.mocked(captureExpenseSmartSave).mockRejectedValue(new Error("smart save rpc down"));
      const ctx = makeAcceptCtx();
      const result = await acceptGmailCandidate(ctx, acceptInput);
      // The transaction is committed: a Smart Save problem must not look like a failed acceptance.
      expect(result.status).toBe("created");
      expect(logSmartSaveCaptureFailure).toHaveBeenCalledTimes(1);
      expect(logSmartSaveCaptureFailure).toHaveBeenCalledWith(
        ctx.supabase, "user-1", "txn-1", 2000, "INR", ACCT_ID, "smart save rpc down",
      );
    });

    it("still reports created when capture throws a non-Error value", async () => {
      vi.mocked(captureExpenseSmartSave).mockRejectedValue("boom");
      const result = await acceptGmailCandidate(makeAcceptCtx(), acceptInput);
      expect(result.status).toBe("created");
      expect(vi.mocked(logSmartSaveCaptureFailure).mock.calls[0]![6]).toBe("boom");
    });

    it("still reports created when the failure log itself also throws", async () => {
      vi.mocked(captureExpenseSmartSave).mockRejectedValue(new Error("smart save rpc down"));
      vi.mocked(logSmartSaveCaptureFailure).mockRejectedValue(new Error("log rpc down"));
      const result = await acceptGmailCandidate(makeAcceptCtx(), acceptInput);
      expect(result.status).toBe("created");
    });

    it("captures on an idempotent replay too (capture is idempotent per transaction)", async () => {
      // A retry after a crash that happened after the commit but before capture
      // gets the same transaction back and gets another chance to capture.
      await acceptGmailCandidate(makeAcceptCtx(), acceptInput);
      await acceptGmailCandidate(makeAcceptCtx(), acceptInput);
      expect(captureExpenseSmartSave).toHaveBeenCalledTimes(2);
      expect(vi.mocked(captureExpenseSmartSave).mock.calls.map((c) => c[1])).toEqual(["txn-1", "txn-1"]);
    });
  });
});

// DE08-A: classifyReferenceMatch and pre-acceptance match check
describe("classifyReferenceMatch", () => {
  it("returns none for empty candidates", () => {
    expect(classifyReferenceMatch([]).strength).toBe("none");
  });

  it("returns none when matched identifiers are only opaque or card_auth_code types", () => {
    const result = classifyReferenceMatch([{
      id: "c2",
      review_status: "accepted",
      created_transaction_id: "txn-2",
      normalized_amount_minor: 2000,
      normalized_date: "2026-12-11",
      normalized_merchant: "asrin store",
      matched_identifiers: [{ type: "opaque", value: "OPAQUE123" }],
    }]);
    expect(result.strength).toBe("none");
  });

  it("returns strong when an accepted candidate with a transaction has a upi_ref match", () => {
    const result = classifyReferenceMatch([{
      id: "c2",
      review_status: "accepted",
      created_transaction_id: "txn-2",
      normalized_amount_minor: 2000,
      normalized_date: "2026-12-11",
      normalized_merchant: "asrin store",
      matched_identifiers: [{ type: "upi_ref", value: "123456789012" }],
    }]);
    expect(result.strength).toBe("strong");
    expect(result.matchingCandidates).toHaveLength(1);
  });

  it("returns strong when matched via utr", () => {
    const result = classifyReferenceMatch([{
      id: "c2",
      review_status: "accepted",
      created_transaction_id: "txn-2",
      normalized_amount_minor: 2000,
      normalized_date: "2026-12-11",
      normalized_merchant: "asrin store",
      matched_identifiers: [{ type: "utr", value: "UTR999" }],
    }]);
    expect(result.strength).toBe("strong");
  });

  it("returns supporting when matched via upi_ref but candidate is still pending", () => {
    const result = classifyReferenceMatch([{
      id: "c2",
      review_status: "pending",
      created_transaction_id: null,
      normalized_amount_minor: 2000,
      normalized_date: "2026-12-11",
      normalized_merchant: "asrin store",
      matched_identifiers: [{ type: "upi_ref", value: "123456789012" }],
    }]);
    expect(result.strength).toBe("supporting");
  });

  it("returns strong over supporting when at least one candidate is accepted+linked", () => {
    const result = classifyReferenceMatch([
      {
        id: "c2",
        review_status: "pending",
        created_transaction_id: null,
        normalized_amount_minor: 2000,
        normalized_date: "2026-12-11",
        normalized_merchant: "asrin store",
        matched_identifiers: [{ type: "upi_ref", value: "123456789012" }],
      },
      {
        id: "c3",
        review_status: "accepted",
        created_transaction_id: "txn-99",
        normalized_amount_minor: 2000,
        normalized_date: "2026-12-11",
        normalized_merchant: "asrin store",
        matched_identifiers: [{ type: "upi_ref", value: "123456789012" }],
      },
    ]);
    expect(result.strength).toBe("strong");
  });
});

describe("acceptGmailCandidate — DE08-A pre-acceptance match check", () => {
  const UPI_REF = "REF-UPI-999";
  const CAND_ID = "d0000000-0000-4000-8000-000000000099";
  const ACCT_ID_D08 = "a0000000-0000-4000-8000-000000000099";
  const CAT_ID_D08 = "c0000000-0000-4000-8000-000000000099";
  const mockTxn = {
    id: "txn-de08",
    user_id: "user-1",
    account_id: ACCT_ID_D08,
    type: "expense" as const,
    amount_minor: 2000,
    currency: "INR",
  };
  const acceptCtx = () => ({
    userId: "user-1",
    email: "user@example.com",
    supabase: {} as unknown as TypedSupabaseClient,
    serviceRoleSupabase: {} as unknown as TypedSupabaseClient,
  });
  const baseInput = {
    candidateId: CAND_ID,
    accountId: ACCT_ID_D08,
    categoryId: CAT_ID_D08,
    amountMinor: 2000,
    occurredAt: "2026-12-11",
  };

  beforeEach(() => {
    vi.mocked(callAcceptGmailCandidateAtomic).mockResolvedValue({
      transaction: mockTxn as unknown as Record<string, unknown>,
      candidate: candidateRow({ id: CAND_ID, review_status: "accepted", created_transaction_id: "txn-de08" }),
    });
    vi.mocked(captureExpenseSmartSave).mockResolvedValue(null);
    vi.mocked(logSmartSaveCaptureFailure).mockResolvedValue(undefined);
    vi.mocked(getGmailCandidateById).mockResolvedValue(candidateRow({ id: CAND_ID, reference_ids: [] }));
    vi.mocked(findCandidatesWithMatchingIdentifiers).mockResolvedValue([]);
  });

  it("proceeds normally when no reference_ids present on candidate", async () => {
    vi.mocked(getGmailCandidateById).mockResolvedValue(
      candidateRow({ id: CAND_ID, reference_ids: [] }),
    );
    const result = await acceptGmailCandidate(acceptCtx(), baseInput);
    expect(result.status).toBe("created");
    expect(findCandidatesWithMatchingIdentifiers).not.toHaveBeenCalled();
  });

  it("proceeds normally when candidate not found by ID", async () => {
    vi.mocked(getGmailCandidateById).mockResolvedValue(null);
    const result = await acceptGmailCandidate(acceptCtx(), baseInput);
    expect(result.status).toBe("created");
  });

  it("returns possible_duplicate when a strong upi_ref match is found", async () => {
    vi.mocked(getGmailCandidateById).mockResolvedValue(
      candidateRow({ id: CAND_ID, reference_ids: [{ type: "upi_ref", value: UPI_REF }] }),
    );
    vi.mocked(findCandidatesWithMatchingIdentifiers).mockResolvedValue([{
      id: "c2",
      review_status: "accepted",
      created_transaction_id: "txn-existing",
      normalized_amount_minor: 2000,
      normalized_date: "2026-12-11",
      normalized_merchant: "asrin store",
      matched_identifiers: [{ type: "upi_ref", value: UPI_REF }],
    }]);
    const result = await acceptGmailCandidate(acceptCtx(), baseInput);
    expect(result.status).toBe("possible_duplicate");
    if (result.status === "possible_duplicate") {
      expect(result.match.strength).toBe("strong");
    }
    expect(callAcceptGmailCandidateAtomic).not.toHaveBeenCalled();
  });

  it("bypasses match check and proceeds when acknowledgedPossibleDuplicate is true", async () => {
    vi.mocked(getGmailCandidateById).mockResolvedValue(
      candidateRow({ id: CAND_ID, reference_ids: [{ type: "upi_ref", value: UPI_REF }] }),
    );
    vi.mocked(findCandidatesWithMatchingIdentifiers).mockResolvedValue([{
      id: "c2",
      review_status: "accepted",
      created_transaction_id: "txn-existing",
      normalized_amount_minor: 2000,
      normalized_date: "2026-12-11",
      normalized_merchant: "asrin store",
      matched_identifiers: [{ type: "upi_ref", value: UPI_REF }],
    }]);
    const result = await acceptGmailCandidate(acceptCtx(), {
      ...baseInput,
      acknowledgedPossibleDuplicate: true,
    });
    expect(result.status).toBe("created");
    expect(findCandidatesWithMatchingIdentifiers).not.toHaveBeenCalled();
  });

  it("returns lookup_unavailable when match lookup throws (STATE D, DE08-B-6)", async () => {
    vi.mocked(getGmailCandidateById).mockResolvedValue(
      candidateRow({ id: CAND_ID, reference_ids: [{ type: "upi_ref", value: UPI_REF }] }),
    );
    vi.mocked(findCandidatesWithMatchingIdentifiers).mockRejectedValue(new Error("DB timeout"));
    const result = await acceptGmailCandidate(acceptCtx(), baseInput);
    expect(result.status).toBe("lookup_unavailable");
    expect(callAcceptGmailCandidateAtomic).not.toHaveBeenCalled();
  });

  it("bypasses match check and proceeds when acknowledgedLookupUnavailable is true (STATE D, DE08-B-6)", async () => {
    vi.mocked(getGmailCandidateById).mockResolvedValue(
      candidateRow({ id: CAND_ID, reference_ids: [{ type: "upi_ref", value: UPI_REF }] }),
    );
    vi.mocked(findCandidatesWithMatchingIdentifiers).mockRejectedValue(new Error("DB timeout"));
    const result = await acceptGmailCandidate(acceptCtx(), {
      ...baseInput,
      acknowledgedLookupUnavailable: true,
    });
    expect(result.status).toBe("created");
    expect(findCandidatesWithMatchingIdentifiers).not.toHaveBeenCalled();
  });

  it("does not trigger match check for opaque-only identifiers", async () => {
    vi.mocked(getGmailCandidateById).mockResolvedValue(
      candidateRow({ id: CAND_ID, reference_ids: [{ type: "opaque", value: "OP-XYZ" }] }),
    );
    const result = await acceptGmailCandidate(acceptCtx(), baseInput);
    expect(result.status).toBe("created");
    // findCandidatesWithMatchingIdentifiers receives opaque id but returns []
    // (the mock default). No possible_duplicate should be raised.
    expect(result.status).not.toBe("possible_duplicate");
  });

  it("same reference across different users cannot trigger match (user scoping)", async () => {
    // The lookup is called with userId from the auth context. The mock verifies
    // the userId argument is passed through.
    vi.mocked(getGmailCandidateById).mockResolvedValue(
      candidateRow({ id: CAND_ID, reference_ids: [{ type: "upi_ref", value: UPI_REF }] }),
    );
    vi.mocked(findCandidatesWithMatchingIdentifiers).mockResolvedValue([]);
    const result = await acceptGmailCandidate(acceptCtx(), baseInput);
    expect(result.status).toBe("created");
    expect(findCandidatesWithMatchingIdentifiers).toHaveBeenCalledWith(
      expect.anything(),
      "user-1",
      CAND_ID,
      expect.arrayContaining([{ type: "upi_ref", value: UPI_REF }]),
    );
  });
});

// ---------------------------------------------------------------------------
// A1-R3 / A1-R6 / A5 (B5) — Account instrument-type matching boundary
// regression tests
//
// A1-R6 (original fix): matchAccount() previously included bank accounts in
// the "compatible" set for debit_card notifications, then matched them by
// name-regex. This produced a false positive: if a bank account's display
// name happened to contain the debit-card suffix digits (e.g. a bank account
// named "HDFC Savings 9999" with a debit card ending 9999), the notification
// was silently auto-assigned. This is not identity proof — the debit-card
// number suffix and the bank account number suffix are distinct identifiers
// that can legitimately differ.
//
// A5/B5 (this pass): matchAccount() was redesigned to key off the structured
// `accounts.last4` column instead of the account display name entirely. The
// debit_card early return is preserved unconditionally — it must never read
// accounts.last4 for a debit-card suffix at all, so a coincidentally equal
// last4 on a bank account can never auto-assign either. The tests below now
// exercise structured last4 fixtures (never names) to prove the exclusion
// holds under the new predicate, not just the retired one.
// ---------------------------------------------------------------------------

// Synthetic debit-card notification fixture (instrument.type = "debit_card"):
// The body contains "debit card ending XXXX" so the parse layer classifies it
// as debit_card — a distinct identifier from the bank account number suffix.
const DEBIT_CARD_NOTIFICATION = {
  messageId: "fixture-debit-card-9999",
  senderAddress: "alerts@hdfc.test",
  subject: "Debit Card Alert",
  receivedAt: "2026-12-25T10:00:00+05:30",
  bodyText:
    "Rs.500.00 debited from your HDFC Bank debit card ending 9999 on 25 Dec 2026. Merchant: Amazon.",
};

describe("A1-R3/A1-R6/A5(B5) — instrument-type matching boundary", () => {
  // ── Test A: structured last4 equality is also blocked for debit_card ─────
  // Under the retired name-regex predicate this scenario was already named
  // to false-positive; under the new last4 predicate the bank account's
  // *structured* last4 coincidentally equals the debit-card suffix. The
  // debit_card early return must still fire before accounts.last4 is ever
  // read, so this must route to Review exactly like every other case.
  it("[B5] debit_card notification cannot match a bank account whose structured last4 coincidentally equals the debit card suffix", async () => {
    const extraction = extractFinancialEmail(DEBIT_CARD_NOTIFICATION);
    expect(extraction.instrument.kind).toBe("present");
    if (extraction.instrument.kind === "present") {
      expect(extraction.instrument.value.type).toBe("debit_card");
      expect(extraction.instrument.value.last4).toBe("9999");
    }
    await persistGmailCandidate(
      makeCtx([
        // This bank account's structured last4 explicitly equals the debit
        // card suffix. Under a naive last4-equality redesign this would be
        // auto-assigned; the debit_card early return must prevent it.
        { id: "bank-1", name: "HDFC Savings", type: "bank", currency: "INR", last4: "9999" },
        { id: "bank-2", name: "Axis Bank Account", type: "bank", currency: "INR", last4: "1111" },
      ]),
      { extraction, receivedAt: DEBIT_CARD_NOTIFICATION.receivedAt },
    );
    const input = vi.mocked(insertGmailCandidateIfAbsent).mock.calls[0]![1];
    expect(input.accountId).toBeNull();
    expect(input.accountMatchRequired).toBe(true);
  });

  // ── Test B: coincidental equality with exactly one eligible account ──────
  it("[B5] debit_card notification routes to Review even when exactly one bank account's last4 coincidentally matches the debit card suffix", async () => {
    const extraction = extractFinancialEmail(DEBIT_CARD_NOTIFICATION);
    await persistGmailCandidate(
      makeCtx([
        { id: "bank-1", name: "HDFC Bank", type: "bank", currency: "INR", last4: "9999" },
      ]),
      { extraction, receivedAt: DEBIT_CARD_NOTIFICATION.receivedAt },
    );
    const input = vi.mocked(insertGmailCandidateIfAbsent).mock.calls[0]![1];
    expect(input.accountId).toBeNull();
    expect(input.accountMatchRequired).toBe(true);
  });

  // ── Test C: no eligible last4 at all ──────────────────────────────────────
  it("[B5] debit_card notification routes to Review regardless of whether any bank account's last4 matches", async () => {
    const extraction = extractFinancialEmail(DEBIT_CARD_NOTIFICATION);
    await persistGmailCandidate(
      makeCtx([
        { id: "bank-1", name: "HDFC Savings Account", type: "bank", currency: "INR", last4: "8584" },
        { id: "bank-2", name: "Axis Bank", type: "bank", currency: "INR", last4: "1111" },
      ]),
      { extraction, receivedAt: DEBIT_CARD_NOTIFICATION.receivedAt },
    );
    const input = vi.mocked(insertGmailCandidateIfAbsent).mock.calls[0]![1];
    expect(input.accountId).toBeNull();
    expect(input.accountMatchRequired).toBe(true);
  });

  // ── [QA gap 1] the debit_card early return skips the account query entirely
  // The outcome-only tests above prove accountId is always null/required for
  // debit_card, but not that accounts.last4 was never read at all. Assert
  // the query itself (ctx.supabase.from) is never invoked, so this is
  // verified structurally by the test, not just by code reading.
  it("[B5] debit_card never invokes the accounts query at all, not just an unmatched outcome", async () => {
    const extraction = extractFinancialEmail(DEBIT_CARD_NOTIFICATION);
    const ctx = makeCtx([{ id: "bank-1", name: "HDFC Savings", type: "bank", currency: "INR", last4: "9999" }]);
    await persistGmailCandidate(ctx, { extraction, receivedAt: DEBIT_CARD_NOTIFICATION.receivedAt });
    expect(ctx.supabase.from).not.toHaveBeenCalledWith("accounts");
  });

  // ── Test D: extracted debit-card evidence is preserved for Review ─────────
  it("[A1-R6] extracted debit-card instrument evidence is preserved in the candidate when routed to Review", async () => {
    const extraction = extractFinancialEmail(DEBIT_CARD_NOTIFICATION);
    await persistGmailCandidate(
      makeCtx([{ id: "bank-1", name: "HDFC Savings", type: "bank", currency: "INR", last4: "9999" }]),
      { extraction, receivedAt: DEBIT_CARD_NOTIFICATION.receivedAt },
    );
    const input = vi.mocked(insertGmailCandidateIfAbsent).mock.calls[0]![1];
    // Routing to Review must not discard the extracted evidence.
    expect(input.accountId).toBeNull();
    expect(input.accountMatchRequired).toBe(true);
    // Instrument data is preserved in extractionWarnings JSONB for the Review flow.
    const instrument = (input.extractionWarnings as Record<string, unknown>)?.instrument as
      | Record<string, unknown>
      | null;
    expect(instrument).not.toBeNull();
    expect(instrument?.type).toBe("debit_card");
    expect(instrument?.last4).toBe("9999");
  });

  // ── Test E: debit_card is not routed to a credit_card account either ─────
  it("[B5] debit_card notification is not routed to a credit_card account even when its structured last4 matches", async () => {
    const extraction = extractFinancialEmail(DEBIT_CARD_NOTIFICATION);
    await persistGmailCandidate(
      makeCtx([{ id: "cc-1", name: "HDFC Credit Card", type: "credit_card", currency: "INR", last4: "9999" }]),
      { extraction, receivedAt: DEBIT_CARD_NOTIFICATION.receivedAt },
    );
    const input = vi.mocked(insertGmailCandidateIfAbsent).mock.calls[0]![1];
    expect(input.accountId).toBeNull();
    expect(input.accountMatchRequired).toBe(true);
  });

  // ── [B5] formerly it.todo("[A5-REQUIRED]...") — now a real, passing test ──
  // matchAccount() has been redesigned to use accounts.last4. This proves the
  // debit_card exclusion survives the redesign: debit-card suffix is a
  // separate identity from accounts.last4 (which stores the bank ACCOUNT
  // NUMBER suffix for type=bank). Coincidental equality must never auto-assign.
  it("[B5] (formerly A5-REQUIRED todo) matchAccount() redesigned to use accounts.last4 still returns {accountId: null, required: true} for debit_card", async () => {
    const extraction = extractFinancialEmail(DEBIT_CARD_NOTIFICATION);
    await persistGmailCandidate(
      makeCtx([
        { id: "bank-1", name: "HDFC Savings", type: "bank", currency: "INR", last4: "9999" },
        { id: "cc-1", name: "HDFC Credit Card", type: "credit_card", currency: "INR", last4: "9999" },
      ]),
      { extraction, receivedAt: DEBIT_CARD_NOTIFICATION.receivedAt },
    );
    const input = vi.mocked(insertGmailCandidateIfAbsent).mock.calls[0]![1];
    expect(input.accountId).toBeNull();
    expect(input.accountMatchRequired).toBe(true);
  });

  // ── [B5] AppSec finding: instrument-type conflict must never auto-match ──
  // A genuine debit-card purchase whose body also contains an unrelated
  // "not applicable for credit card EMI" disclaimer. Before the companion
  // parser fix (extractInstrument() in packages/domain/core), this silently
  // resolved to credit_card and bypassed the debit_card exclusion entirely,
  // letting it auto-match a real credit_card account. The parser now
  // reports this as instrument.kind === "conflicting", which must route to
  // Review the same as every other non-"present" instrument state.
  it("[B5] an email containing both debit-card and credit-card phrases never auto-matches any account", async () => {
    const extraction = extractFinancialEmail({
      messageId: "fixture-instrument-type-conflict",
      senderAddress: "alerts@hdfc.test",
      subject: "Card Alert",
      receivedAt: "2026-12-19T10:00:00+05:30",
      bodyText:
        "Rs.2,500.00 was used on your debit card ending 9999 on 19 Dec 2026.\n" +
        "Note: This alert is not applicable for credit card EMI conversions.",
    });
    expect(extraction.instrument.kind).toBe("conflicting");
    await persistGmailCandidate(
      makeCtx([
        { id: "cc-1", name: "HDFC Credit Card", type: "credit_card", currency: "INR", last4: "9999" },
        { id: "bank-1", name: "HDFC Savings", type: "bank", currency: "INR", last4: "9999" },
      ]),
      { extraction, receivedAt: "2026-12-19T10:00:00+05:30" },
    );
    const input = vi.mocked(insertGmailCandidateIfAbsent).mock.calls[0]![1];
    expect(input.accountId).toBeNull();
    expect(input.accountMatchRequired).toBe(true);
  });

  // ── [B5] unsupported instrument type: no reliable identity to compare ────
  it("[B5] a wallet instrument never matches an account, regardless of last4", async () => {
    const extraction = extractFinancialEmail({
      messageId: "fixture-wallet",
      senderAddress: "alerts@wallet.test",
      subject: "Wallet debit",
      receivedAt: "2026-12-19T10:00:00+05:30",
      bodyText: "Rs.120.00 debited from your Paytm wallet ending 9999 on 19 Dec 2026.",
    });
    await persistGmailCandidate(
      makeCtx([{ id: "bank-1", name: "HDFC Savings", type: "bank", currency: "INR", last4: "9999" }]),
      { extraction, receivedAt: "2026-12-19T10:00:00+05:30" },
    );
    const input = vi.mocked(insertGmailCandidateIfAbsent).mock.calls[0]![1];
    expect(input.accountId).toBeNull();
    expect(input.accountMatchRequired).toBe(true);
  });

  // ── [B5] malformed last4 defensive guard ──────────────────────────────────
  it("[B5] a malformed (non-4-digit) extracted last4 never reaches the equality comparison", async () => {
    const extraction = extractFinancialEmail(HDFC_EVIDENCE);
    // Construct a malformed extraction by cloning and corrupting the instrument
    // value directly — exercising the defensive guard rather than relying on
    // the upstream parser invariant to hold forever.
    const malformed = {
      ...extraction,
      instrument:
        extraction.instrument.kind === "present"
          ? { kind: "present" as const, value: { ...extraction.instrument.value, last4: "85" } }
          : extraction.instrument,
    };
    await persistGmailCandidate(
      makeCtx([{ id: "acc-1", name: "HDFC Bank", type: "bank", currency: "INR", last4: "85" }]),
      { extraction: malformed, receivedAt: HDFC_EVIDENCE.receivedAt },
    );
    const input = vi.mocked(insertGmailCandidateIfAbsent).mock.calls[0]![1];
    expect(input.accountId).toBeNull();
    expect(input.accountMatchRequired).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Phase 2 residual-risk verification (Prompt 7): a truncation-induced
// mis-paired (amount, date) extraction must never become anything other
// than a pending candidate awaiting human review.
// ---------------------------------------------------------------------------

describe("persistGmailCandidate — truncated/mis-paired extraction never bypasses review", () => {
  it("stores a mis-paired truncated extraction as an ordinary PENDING candidate (with body_truncated preserved), and never calls the transaction-creation path", async () => {
    // Same adversarial construction as
    // gmailEmail/truncation-pairing.test.ts: an unrelated login date
    // survives truncation as the only date, while the real transaction's
    // own date is pushed past the MAX_BODY_LENGTH cap and dropped.
    const unrelatedDateSentence = "Your last successful login was recorded on 01 Jan 2026.";
    const chargeIntro = "A new charge of Rs.733.00 was debited from your account via UPI on ";
    const chargeTail = "15 Mar 2026 for Coffee Shop purchase. Thank you for banking with us.";
    const fillerLen = MAX_BODY_LENGTH - (unrelatedDateSentence.length + 2 + chargeIntro.length);
    const prefix = `${unrelatedDateSentence} ${"F".repeat(fillerLen)} ${chargeIntro}`;
    const bodyText = prefix + chargeTail;

    const extraction = extractFinancialEmail({
      messageId: "adversarial-pairing-persist-1",
      senderAddress: "alerts@hdfcbank.com",
      subject: "Account notice",
      receivedAt: "2026-03-15T10:00:00+05:30",
      bodyText,
    });

    // Sanity: this really is the mis-pairing case, not some other shape.
    expect(extraction.warnings).toContain("body_truncated");
    expect(extraction.amount.kind).toBe("present");
    expect(extraction.occurredAt.kind).toBe("present");
    if (extraction.occurredAt.kind === "present") {
      expect(extraction.occurredAt.value).toBe("2026-01-01");
    }

    const result = await persistGmailCandidate(makeCtx(), {
      extraction,
      receivedAt: "2026-03-15T10:00:00+05:30",
    });

    // Only ever a pending candidate row — persistGmailCandidate has no path
    // that creates a transaction or auto-confirms anything.
    expect(result.status).toBe("inserted");
    expect(callAcceptGmailCandidateAtomic).not.toHaveBeenCalled();
    const input = vi.mocked(insertGmailCandidateIfAbsent).mock.calls[0]![1];
    expect((input.extractionWarnings as { warnings: string[] }).warnings).toContain("body_truncated");
    // The row this test's own mock returns is the fixture's pending row —
    // persistGmailCandidate never overrides review_status itself.
    expect(result.status === "inserted" && result.candidate.review_status).toBe("pending");
  });
});
