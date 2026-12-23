import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  insertGmailCandidateIfAbsent,
  getGmailCandidateByMessageKey,
  getGmailCandidateById,
  updatePendingGmailCandidate,
  resolvePendingGmailCandidate,
  listGmailCandidates,
  type InsertGmailCandidateInput,
} from "./gmailFinancialCandidatesRepo.js";

/**
 * Supabase-style chainable mock. Every method returns the chain, and the
 * chain is thenable so `await query` resolves to the configured terminal.
 */
function makeChain(terminal: { data: unknown; error: unknown }) {
  const chain: Record<string, unknown> = {};
  const noop = () => chain;
  for (const method of ["from", "select", "insert", "upsert", "update", "delete", "eq", "is", "in", "or", "neq", "order", "limit"]) {
    chain[method] = vi.fn(noop);
  }
  chain.maybeSingle = vi.fn(async () => terminal);
  chain.single = vi.fn(async () => terminal);
  chain.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
    Promise.resolve(terminal).then(resolve, reject);
  return chain;
}

const INPUT: InsertGmailCandidateInput = {
  userId: "u1",
  gmailMessageId: "msg-1",
  gmailThreadId: "thread-1",
  gmailAttachmentId: "",
  senderDomain: "hdfcbank.com",
  receivedAt: "2026-12-11T14:57:00+05:30",
  parserVersion: "gmailEmail@1.0.0",
  candidateType: "transaction",
  direction: null,
  accountId: null,
  normalizedAmountMinor: 2000,
  currency: "INR",
  normalizedDate: "2026-12-11",
  normalizedMerchant: "asrin store",
  referenceId: "123456789012",
  confidenceScore: 0.78,
  accountMatchRequired: true,
  extractionWarnings: { eventType: "upi_payment" },
};

const ROW = {
  id: "cand-1",
  user_id: "u1",
  gmail_message_id: "msg-1",
  gmail_attachment_id: "",
  review_status: "pending",
};

beforeEach(() => vi.clearAllMocks());

describe("insertGmailCandidateIfAbsent", () => {
  it("inserts with the idempotency conflict target and returns the row", async () => {
    const c = makeChain({ data: [ROW], error: null });
    const result = await insertGmailCandidateIfAbsent(c as never, INPUT);
    expect(result.inserted).toBe(true);
    expect(result.row?.id).toBe("cand-1");
    const upsertArgs = (c.upsert as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(upsertArgs[1]).toMatchObject({
      onConflict: "user_id,gmail_message_id,gmail_attachment_id",
      ignoreDuplicates: true,
    });
  });

  it("returns the existing row when the idempotency key already exists", async () => {
    const c = makeChain({ data: [], error: null });
    (c.maybeSingle as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { ...ROW, review_status: "rejected" },
      error: null,
    });
    const result = await insertGmailCandidateIfAbsent(c as never, INPUT);
    expect(result.inserted).toBe(false);
    expect(result.row?.review_status).toBe("rejected");
  });

  it("scopes the existing-row lookup to the user and message key", async () => {
    const c = makeChain({ data: [], error: null });
    (c.maybeSingle as ReturnType<typeof vi.fn>).mockResolvedValue({ data: null, error: null });
    await insertGmailCandidateIfAbsent(c as never, INPUT);
    const eqArgs = (c.eq as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[1]);
    expect(eqArgs).toContain("u1");
    expect(eqArgs).toContain("msg-1");
    expect(eqArgs).toContain("");
  });

  it("throws on database error", async () => {
    const c = makeChain({ data: null, error: { message: "db error" } });
    await expect(insertGmailCandidateIfAbsent(c as never, INPUT)).rejects.toMatchObject({
      message: "db error",
    });
  });
});

describe("getGmailCandidateByMessageKey", () => {
  it("queries by user, message and attachment sentinel", async () => {
    const c = makeChain({ data: ROW, error: null });
    const row = await getGmailCandidateByMessageKey(c as never, "u1", "msg-1", "");
    expect(row?.id).toBe("cand-1");
    const eqArgs = (c.eq as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[1]);
    expect(eqArgs).toEqual(["u1", "msg-1", ""]);
  });

  it("returns null when absent", async () => {
    const c = makeChain({ data: null, error: null });
    expect(await getGmailCandidateByMessageKey(c as never, "u1", "msg-1", "")).toBeNull();
  });
});

describe("getGmailCandidateById", () => {
  it("queries by id scoped to the owning user", async () => {
    const c = makeChain({ data: ROW, error: null });
    const row = await getGmailCandidateById(c as never, "u1", "cand-1");
    expect(row?.id).toBe("cand-1");
    const eqArgs = (c.eq as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[1]);
    expect(eqArgs).toEqual(["u1", "cand-1"]);
  });

  it("returns null when the candidate is missing or not owned by this user", async () => {
    const c = makeChain({ data: null, error: null });
    expect(await getGmailCandidateById(c as never, "u1", "cand-1")).toBeNull();
  });

  it("throws on database error", async () => {
    const c = makeChain({ data: null, error: { message: "db error" } });
    await expect(getGmailCandidateById(c as never, "u1", "cand-1")).rejects.toMatchObject({
      message: "db error",
    });
  });
});

describe("updatePendingGmailCandidate", () => {
  it("writes only while pending and scoped to the owner", async () => {
    const c = makeChain({ data: [{ ...ROW, review_status: "pending" }], error: null });
    const row = await updatePendingGmailCandidate(c as never, "u1", "cand-1", {
      confidenceScore: 0.9,
      extractionWarnings: { eventType: "upi_payment" },
    });
    expect(row?.review_status).toBe("pending");
    const eqArgs = (c.eq as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[1]);
    expect(eqArgs).toContain("u1");
    expect(eqArgs).toContain("cand-1");
    expect(eqArgs).toContain("pending");
  });

  it("returns null (no overwrite) when the candidate is already reviewed", async () => {
    const c = makeChain({ data: [], error: null });
    expect(
      await updatePendingGmailCandidate(c as never, "u1", "cand-1", { confidenceScore: 0.9 }),
    ).toBeNull();
  });

  it("returns null without a query when the patch is empty", async () => {
    const c = makeChain({ data: [ROW], error: null });
    expect(await updatePendingGmailCandidate(c as never, "u1", "cand-1", {})).toBeNull();
    expect(c.update).not.toHaveBeenCalled();
  });
});

describe("resolvePendingGmailCandidate", () => {
  it("transitions pending -> rejected with an owner and pending filter", async () => {
    const c = makeChain({ data: [{ ...ROW, review_status: "rejected" }], error: null });
    const row = await resolvePendingGmailCandidate(c as never, "u1", "cand-1", "rejected");
    expect(row?.review_status).toBe("rejected");
    const updateArg = (c.update as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as Record<string, unknown>;
    expect(updateArg.review_status).toBe("rejected");
    const eqArgs = (c.eq as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[1]);
    expect(eqArgs).toContain("pending");
    expect(eqArgs).toContain("u1");
  });

  it("returns null when the candidate is not pending or not owned", async () => {
    const c = makeChain({ data: [], error: null });
    expect(await resolvePendingGmailCandidate(c as never, "u1", "cand-1", "rejected")).toBeNull();
  });
});

describe("listGmailCandidates", () => {
  it("orders by creation and optionally filters review status", async () => {
    const c = makeChain({ data: [ROW], error: null });
    const rows = await listGmailCandidates(c as never, "u1", "pending");
    expect(rows).toHaveLength(1);
    expect(c.order).toHaveBeenCalledWith("created_at", { ascending: false });
    const eqArgs = (c.eq as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[1]);
    expect(eqArgs).toContain("u1");
    expect(eqArgs).toContain("pending");
  });
});
