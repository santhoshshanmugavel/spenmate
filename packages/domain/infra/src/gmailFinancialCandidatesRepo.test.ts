import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  insertGmailCandidateIfAbsent,
  getGmailCandidateByMessageKey,
  getGmailCandidateById,
  updatePendingGmailCandidate,
  resolvePendingGmailCandidate,
  listGmailCandidates,
  findCandidatesWithMatchingIdentifiers,
  type InsertGmailCandidateInput,
  type GmailCandidateIdentifier,
} from "./gmailFinancialCandidatesRepo.js";

/**
 * Supabase-style chainable mock. Every method returns the chain, and the
 * chain is thenable so `await query` resolves to the configured terminal.
 */
function makeChain(terminal: { data: unknown; error: unknown }) {
  const chain: Record<string, unknown> = {};
  const noop = () => chain;
  for (const method of ["from", "select", "insert", "upsert", "update", "delete", "eq", "is", "in", "or", "filter", "neq", "order", "limit"]) {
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
  referenceIds: [{ type: "upi_ref" as const, value: "123456789012" }],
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
  reference_ids: [],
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

describe("findCandidatesWithMatchingIdentifiers (DE08-A)", () => {
  const UPI_REF: GmailCandidateIdentifier = { type: "upi_ref", value: "REF-123" };
  const OPAQUE: GmailCandidateIdentifier = { type: "opaque", value: "OP-XYZ" };

  it("returns [] without querying the DB when no authoritative identifiers are present", async () => {
    const c = makeChain({ data: [], error: null });
    const result = await findCandidatesWithMatchingIdentifiers(c as never, "u1", "cand-1", [OPAQUE]);
    expect(result).toEqual([]);
    expect(c.from).not.toHaveBeenCalled();
  });

  it("returns [] without querying the DB when referenceIds is empty", async () => {
    const c = makeChain({ data: [], error: null });
    const result = await findCandidatesWithMatchingIdentifiers(c as never, "u1", "cand-1", []);
    expect(result).toEqual([]);
    expect(c.from).not.toHaveBeenCalled();
  });

  it("applies user_id filter to scope results to the authenticated user", async () => {
    const c = makeChain({ data: [], error: null });
    await findCandidatesWithMatchingIdentifiers(c as never, "user-99", "cand-1", [UPI_REF]);
    const eqArgs = (c.eq as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[1]);
    expect(eqArgs).toContain("user-99");
  });

  it("excludes the source candidate from the result set", async () => {
    const c = makeChain({ data: [], error: null });
    await findCandidatesWithMatchingIdentifiers(c as never, "u1", "cand-src", [UPI_REF]);
    expect(c.neq).toHaveBeenCalledWith("id", "cand-src");
  });

  it("issues one filter query per authoritative identifier with cs containment", async () => {
    const c = makeChain({ data: [], error: null });
    const UTR: GmailCandidateIdentifier = { type: "utr", value: "UTR-456" };
    await findCandidatesWithMatchingIdentifiers(c as never, "u1", "cand-1", [UPI_REF, UTR]);
    const filterCalls = (c.filter as ReturnType<typeof vi.fn>).mock.calls;
    // One .filter() call per authoritative identifier
    expect(filterCalls).toHaveLength(2);
    const filterValues = filterCalls.map((call) => call[2] as string);
    expect(filterValues.some((v) => v.includes(UPI_REF.value))).toBe(true);
    expect(filterValues.some((v) => v.includes(UTR.value))).toBe(true);
    expect(filterCalls.every((call) => call[0] === "reference_ids" && call[1] === "cs")).toBe(true);
  });

  it("applies a limit to cap the result set", async () => {
    const c = makeChain({ data: [], error: null });
    await findCandidatesWithMatchingIdentifiers(c as never, "u1", "cand-1", [UPI_REF]);
    expect(c.limit).toHaveBeenCalledWith(10);
  });

  it("maps rows to MatchingCandidateSummary and identifies matched_identifiers", async () => {
    const matchingRow = {
      id: "cand-2",
      review_status: "accepted",
      created_transaction_id: "txn-99",
      normalized_amount_minor: 2000,
      normalized_date: "2026-12-11",
      normalized_merchant: "asrin store",
      reference_ids: [UPI_REF, OPAQUE],
    };
    const c = makeChain({ data: [matchingRow], error: null });
    const results = await findCandidatesWithMatchingIdentifiers(c as never, "u1", "cand-1", [UPI_REF]);
    expect(results).toHaveLength(1);
    expect(results[0]!.id).toBe("cand-2");
    expect(results[0]!.review_status).toBe("accepted");
    expect(results[0]!.created_transaction_id).toBe("txn-99");
    expect(results[0]!.matched_identifiers).toEqual([UPI_REF]);
  });

  it("excludes opaque identifiers from matched_identifiers even if present in the row", async () => {
    const matchingRow = {
      id: "cand-2",
      review_status: "pending",
      created_transaction_id: null,
      normalized_amount_minor: null,
      normalized_date: null,
      normalized_merchant: null,
      reference_ids: [OPAQUE, UPI_REF],
    };
    const c = makeChain({ data: [matchingRow], error: null });
    const results = await findCandidatesWithMatchingIdentifiers(c as never, "u1", "cand-1", [UPI_REF]);
    expect(results[0]!.matched_identifiers).not.toContainEqual(OPAQUE);
    expect(results[0]!.matched_identifiers).toContainEqual(UPI_REF);
  });

  it("throws when the database returns an error", async () => {
    const c = makeChain({ data: null, error: { message: "timeout" } });
    await expect(
      findCandidatesWithMatchingIdentifiers(c as never, "u1", "cand-1", [UPI_REF]),
    ).rejects.toMatchObject({ message: "timeout" });
  });

  // ── Union deduplication ──────────────────────────────────────────────────

  it("deduplicates when two filter queries both return the same candidate id", async () => {
    // Both UPI_REF and UTR queries find the same candidate ('cand-dup').
    // The function must return it exactly once, not twice.
    const UTR: GmailCandidateIdentifier = { type: "utr", value: "UTR-456" };
    const sharedRow = {
      id: "cand-dup",
      review_status: "accepted",
      created_transaction_id: null,
      normalized_amount_minor: 5000,
      normalized_date: "2026-12-15",
      normalized_merchant: "paytm",
      reference_ids: [UPI_REF, UTR],
    };

    // First call returns sharedRow; second returns sharedRow again (same candidate id).
    let callCount = 0;
    const chain: Record<string, unknown> = {};
    const noop = () => chain;
    for (const method of ["from", "select", "insert", "upsert", "update", "delete", "eq", "is", "in", "or", "filter", "neq", "order", "limit"]) {
      chain[method] = vi.fn(noop);
    }
    chain.maybeSingle = vi.fn(async () => ({ data: null, error: null }));
    chain.single = vi.fn(async () => ({ data: null, error: null }));
    chain.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
      // Alternate: first query returns [sharedRow], second returns [sharedRow] again
      callCount++;
      return Promise.resolve({ data: [sharedRow], error: null }).then(resolve, reject);
    };

    const results = await findCandidatesWithMatchingIdentifiers(chain as never, "u1", "cand-src", [UPI_REF, UTR]);
    expect(results).toHaveLength(1);
    expect(results[0]!.id).toBe("cand-dup");
    expect(callCount).toBe(2); // two filter queries were issued
  });

  it("preserves distinct candidate ids when queries return different rows", async () => {
    const UTR: GmailCandidateIdentifier = { type: "utr", value: "UTR-456" };
    const rowA = { id: "cand-a", review_status: "pending", created_transaction_id: null, normalized_amount_minor: 1000, normalized_date: "2026-12-10", normalized_merchant: "m1", reference_ids: [UPI_REF] };
    const rowB = { id: "cand-b", review_status: "accepted", created_transaction_id: "txn-9", normalized_amount_minor: 2000, normalized_date: "2026-12-12", normalized_merchant: "m2", reference_ids: [UTR] };

    let callIndex = 0;
    const responses = [
      { data: [rowA], error: null },
      { data: [rowB], error: null },
    ];
    const chain: Record<string, unknown> = {};
    const noop = () => chain;
    for (const method of ["from", "select", "insert", "upsert", "update", "delete", "eq", "is", "in", "or", "filter", "neq", "order", "limit"]) {
      chain[method] = vi.fn(noop);
    }
    chain.maybeSingle = vi.fn(async () => ({ data: null, error: null }));
    chain.single = vi.fn(async () => ({ data: null, error: null }));
    chain.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
      Promise.resolve(responses[callIndex++] ?? { data: [], error: null }).then(resolve, reject);

    const results = await findCandidatesWithMatchingIdentifiers(chain as never, "u1", "cand-src", [UPI_REF, UTR]);
    expect(results).toHaveLength(2);
    expect(results.map((r) => r.id).sort()).toEqual(["cand-a", "cand-b"]);
  });

  it("bounds the final result at 10 unique candidates", async () => {
    // Simulate 10 rows from one query and 1 overlapping row from a second query.
    const UTR: GmailCandidateIdentifier = { type: "utr", value: "UTR-456" };
    const makeRow = (n: number) => ({ id: `cand-${n}`, review_status: "pending" as const, created_transaction_id: null, normalized_amount_minor: 1000, normalized_date: "2026-12-10", normalized_merchant: "m", reference_ids: [UPI_REF] });
    const tenRows = Array.from({ length: 10 }, (_, i) => makeRow(i));
    const overlapRow = makeRow(0); // same id as first row

    let callIndex = 0;
    const responses = [
      { data: tenRows, error: null },
      { data: [overlapRow], error: null }, // already in map
    ];
    const chain: Record<string, unknown> = {};
    const noop = () => chain;
    for (const method of ["from", "select", "insert", "upsert", "update", "delete", "eq", "is", "in", "or", "filter", "neq", "order", "limit"]) {
      chain[method] = vi.fn(noop);
    }
    chain.maybeSingle = vi.fn(async () => ({ data: null, error: null }));
    chain.single = vi.fn(async () => ({ data: null, error: null }));
    chain.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
      Promise.resolve(responses[callIndex++] ?? { data: [], error: null }).then(resolve, reject);

    const results = await findCandidatesWithMatchingIdentifiers(chain as never, "u1", "cand-src", [UPI_REF, UTR]);
    expect(results).toHaveLength(10);
    expect(new Set(results.map((r) => r.id)).size).toBe(10); // all unique
  });

  // ── Partial query failure behavior ───────────────────────────────────────

  it("throws when any single filter query returns an error (fail-closed for advisory path)", async () => {
    // With two identifiers, first query succeeds, second fails.
    // The function should throw so the caller (gmailCandidates.ts) catches and proceeds to acceptance — not silently emit partial results.
    const UTR: GmailCandidateIdentifier = { type: "utr", value: "UTR-456" };
    const goodRow = { id: "cand-good", review_status: "pending" as const, created_transaction_id: null, normalized_amount_minor: 1000, normalized_date: "2026-12-10", normalized_merchant: "m", reference_ids: [UPI_REF] };

    let callIndex = 0;
    const responses = [
      { data: [goodRow], error: null },
      { data: null, error: { message: "db unavailable" } },
    ];
    const chain: Record<string, unknown> = {};
    const noop = () => chain;
    for (const method of ["from", "select", "insert", "upsert", "update", "delete", "eq", "is", "in", "or", "filter", "neq", "order", "limit"]) {
      chain[method] = vi.fn(noop);
    }
    chain.maybeSingle = vi.fn(async () => ({ data: null, error: null }));
    chain.single = vi.fn(async () => ({ data: null, error: null }));
    chain.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
      Promise.resolve(responses[callIndex++] ?? { data: [], error: null }).then(resolve, reject);

    await expect(
      findCandidatesWithMatchingIdentifiers(chain as never, "u1", "cand-src", [UPI_REF, UTR]),
    ).rejects.toMatchObject({ message: "db unavailable" });
  });

  it("throws when multiple filter queries all return errors", async () => {
    const UTR: GmailCandidateIdentifier = { type: "utr", value: "UTR-456" };
    const dbErr = { message: "connection refused" };

    let callIndex = 0;
    const responses = [
      { data: null, error: dbErr },
      { data: null, error: dbErr },
    ];
    const chain: Record<string, unknown> = {};
    const noop = () => chain;
    for (const method of ["from", "select", "insert", "upsert", "update", "delete", "eq", "is", "in", "or", "filter", "neq", "order", "limit"]) {
      chain[method] = vi.fn(noop);
    }
    chain.maybeSingle = vi.fn(async () => ({ data: null, error: null }));
    chain.single = vi.fn(async () => ({ data: null, error: null }));
    chain.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
      Promise.resolve(responses[callIndex++] ?? { data: [], error: null }).then(resolve, reject);

    await expect(
      findCandidatesWithMatchingIdentifiers(chain as never, "u1", "cand-src", [UPI_REF, UTR]),
    ).rejects.toMatchObject({ message: "connection refused" });
  });

  it("throws when the first query fails even if a later query would succeed (Scenario: first-fails)", async () => {
    // Verifies fail-closed: even with partial results available, any error propagates.
    const UTR: GmailCandidateIdentifier = { type: "utr", value: "UTR-456" };
    const goodRow = { id: "cand-good", review_status: "pending" as const, created_transaction_id: null, normalized_amount_minor: 1000, normalized_date: "2026-12-10", normalized_merchant: "m", reference_ids: [UTR] };

    let callIndex = 0;
    const responses = [
      { data: null, error: { message: "first query db error" } },
      { data: [goodRow], error: null },
    ];
    const chain: Record<string, unknown> = {};
    const noop = () => chain;
    for (const method of ["from", "select", "insert", "upsert", "update", "delete", "eq", "is", "in", "or", "filter", "neq", "order", "limit"]) {
      chain[method] = vi.fn(noop);
    }
    chain.maybeSingle = vi.fn(async () => ({ data: null, error: null }));
    chain.single = vi.fn(async () => ({ data: null, error: null }));
    chain.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
      Promise.resolve(responses[callIndex++] ?? { data: [], error: null }).then(resolve, reject);

    await expect(
      findCandidatesWithMatchingIdentifiers(chain as never, "u1", "cand-src", [UPI_REF, UTR]),
    ).rejects.toMatchObject({ message: "first query db error" });
  });

  // ── Scenario C — mixed overlap ───────────────────────────────────────────

  it("deduplicates mixed-overlap results (Scenario C: A→X,Y  B→Y,Z  result→X,Y,Z)", async () => {
    // Query for UPI_REF returns cand-x and cand-y.
    // Query for UTR returns cand-y and cand-z.
    // Final result must contain all three, each exactly once.
    const UTR: GmailCandidateIdentifier = { type: "utr", value: "UTR-456" };
    const BANK: GmailCandidateIdentifier = { type: "bank_ref", value: "BANK-789" };
    const makeRow = (id: string, refs: GmailCandidateIdentifier[]) => ({
      id,
      review_status: "pending" as const,
      created_transaction_id: null,
      normalized_amount_minor: 1000,
      normalized_date: "2026-12-15",
      normalized_merchant: "m",
      reference_ids: refs,
    });
    const rowX = makeRow("cand-x", [UPI_REF]);
    const rowY = makeRow("cand-y", [UPI_REF, UTR]);
    const rowZ = makeRow("cand-z", [UTR, BANK]);

    let callIndex = 0;
    const responses = [
      { data: [rowX, rowY], error: null }, // UPI_REF query → X, Y
      { data: [rowY, rowZ], error: null }, // UTR query → Y, Z
    ];
    const chain: Record<string, unknown> = {};
    const noop = () => chain;
    for (const method of ["from", "select", "insert", "upsert", "update", "delete", "eq", "is", "in", "or", "filter", "neq", "order", "limit"]) {
      chain[method] = vi.fn(noop);
    }
    chain.maybeSingle = vi.fn(async () => ({ data: null, error: null }));
    chain.single = vi.fn(async () => ({ data: null, error: null }));
    chain.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
      Promise.resolve(responses[callIndex++] ?? { data: [], error: null }).then(resolve, reject);

    const results = await findCandidatesWithMatchingIdentifiers(chain as never, "u1", "cand-src", [UPI_REF, UTR]);
    expect(results).toHaveLength(3);
    expect(results.map((r) => r.id).sort()).toEqual(["cand-x", "cand-y", "cand-z"]);
    // cand-y is in both query results — appears once only
    expect(results.filter((r) => r.id === "cand-y")).toHaveLength(1);
  });

  // ── Scenario D — ordering ────────────────────────────────────────────────

  it("preserves first-encounter insertion order across query results (Scenario D: ordering)", async () => {
    // The implementation uses Map insertion order: first query's rows appear first.
    // This is deterministic given stable per-query ordering from PostgREST.
    const UTR: GmailCandidateIdentifier = { type: "utr", value: "UTR-456" };
    const makeRow = (id: string) => ({ id, review_status: "pending" as const, created_transaction_id: null, normalized_amount_minor: 1000, normalized_date: "2026-12-10", normalized_merchant: "m", reference_ids: [UPI_REF] });

    let callIndex = 0;
    const responses = [
      { data: [makeRow("cand-first"), makeRow("cand-second")], error: null },
      { data: [makeRow("cand-second"), makeRow("cand-third")], error: null }, // cand-second already seen
    ];
    const chain: Record<string, unknown> = {};
    const noop = () => chain;
    for (const method of ["from", "select", "insert", "upsert", "update", "delete", "eq", "is", "in", "or", "filter", "neq", "order", "limit"]) {
      chain[method] = vi.fn(noop);
    }
    chain.maybeSingle = vi.fn(async () => ({ data: null, error: null }));
    chain.single = vi.fn(async () => ({ data: null, error: null }));
    chain.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
      Promise.resolve(responses[callIndex++] ?? { data: [], error: null }).then(resolve, reject);

    const results = await findCandidatesWithMatchingIdentifiers(chain as never, "u1", "cand-src", [UPI_REF, UTR]);
    expect(results).toHaveLength(3);
    // First-encounter insertion order: first query's cand-first comes before cand-second,
    // which comes before cand-third (new from second query).
    expect(results[0]!.id).toBe("cand-first");
    expect(results[1]!.id).toBe("cand-second");
    expect(results[2]!.id).toBe("cand-third");
  });

  // ── Scenario F — multi-identifier source exclusion ───────────────────────

  it("excludes the source candidate from all query results when multiple identifiers are used (Scenario F)", async () => {
    // With two authoritative identifiers, the source candidate might appear in
    // either query's results. The .neq("id", currentCandidateId) filter must
    // be applied to every per-identifier query, not just the first one.
    const UTR: GmailCandidateIdentifier = { type: "utr", value: "UTR-456" };
    const sourceRow = { id: "cand-src", review_status: "pending" as const, created_transaction_id: null, normalized_amount_minor: 1000, normalized_date: "2026-12-10", normalized_merchant: "m", reference_ids: [UPI_REF, UTR] };
    const otherRow = { id: "cand-other", review_status: "pending" as const, created_transaction_id: null, normalized_amount_minor: 2000, normalized_date: "2026-12-11", normalized_merchant: "n", reference_ids: [UTR] };

    let callIndex = 0;
    // Simulate DB returning source candidate alongside a legitimate match.
    // The .neq filter is issued per-query; in the mock this is verified via neq calls.
    const responses = [
      { data: [otherRow], error: null },   // first query excludes cand-src via .neq()
      { data: [otherRow], error: null },   // second query also excludes cand-src via .neq()
    ];
    const chain: Record<string, unknown> = {};
    const noop = () => chain;
    for (const method of ["from", "select", "insert", "upsert", "update", "delete", "eq", "is", "in", "or", "filter", "neq", "order", "limit"]) {
      chain[method] = vi.fn(noop);
    }
    chain.maybeSingle = vi.fn(async () => ({ data: null, error: null }));
    chain.single = vi.fn(async () => ({ data: null, error: null }));
    chain.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
      Promise.resolve(responses[callIndex++] ?? { data: [], error: null }).then(resolve, reject);

    const results = await findCandidatesWithMatchingIdentifiers(chain as never, "u1", "cand-src", [UPI_REF, UTR]);
    // Source candidate must not appear in results.
    expect(results.map((r) => r.id)).not.toContain("cand-src");
    // .neq("id", "cand-src") must be called once per identifier query (two queries).
    const neqCalls = (chain.neq as ReturnType<typeof vi.fn>).mock.calls;
    expect(neqCalls.filter((c) => c[0] === "id" && c[1] === "cand-src")).toHaveLength(2);
  });
});
