import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GmailCandidateRow } from "@spencare/domain-application";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  getProfile: vi.fn(),
  getCandidate: vi.fn(),
  accept: vi.fn(),
  reject: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabaseClient: vi.fn(async () => ({
    auth: { getUser: mocks.getUser },
  })),
}));
vi.mock("@/lib/supabase/service", () => ({
  createServiceRoleSupabaseClient: vi.fn(() => ({})),
}));
vi.mock("@spencare/domain-application", () => ({
  getProfile: (...args: unknown[]) => mocks.getProfile(...args),
  getGmailCandidateById: (...args: unknown[]) => mocks.getCandidate(...args),
  acceptGmailCandidate: (...args: unknown[]) => mocks.accept(...args),
  rejectGmailCandidate: (...args: unknown[]) => mocks.reject(...args),
}));

import { acceptGmailCandidateAction } from "./actions";

function rawCandidate(overrides: Partial<GmailCandidateRow> = {}): GmailCandidateRow {
  return {
    id: "cand-1",
    user_id: "u1",
    gmail_message_id: "msg-1",
    gmail_thread_id: "thread-1",
    gmail_attachment_id: "",
    sender: "hdfcbank.com",
    received_at: "2026-12-11T14:57:00+05:30",
    extracted_at: "2026-12-20T00:00:00Z",
    parser_version: "gmailEmail@1.0.0",
    candidate_type: "transaction",
    direction: "expense",
    account_id: "acc-1",
    normalized_amount_minor: 2000,
    currency: "INR",
    normalized_date: "2026-12-11",
    normalized_merchant: "asrin store",
    reference_id: "REF123",
    reference_ids: [],
    confidence_score: 0.85,
    account_match_required: false,
    extraction_warnings: { warnings: [] },
    review_status: "pending",
    created_transaction_id: null,
    duplicate_of_transaction_id: null,
    created_at: "2026-12-20T00:00:00Z",
    updated_at: "2026-12-20T00:00:00Z",
    ...overrides,
  };
}

const baseInput = {
  candidateId: "cand-1",
  accountId: "acc-id",
  categoryId: "cat-id",
  occurredAt: "2026-12-11",
  description: "Dinner",
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: "u1", email: "t@example.com" } } });
  mocks.getProfile.mockResolvedValue({ privacy_mode_enabled: false });
  mocks.getCandidate.mockResolvedValue(null);
  mocks.accept.mockResolvedValue({
    status: "created",
    transaction: { id: "txn-1", amount_minor: 2000 },
    candidate: rawCandidate(),
  });
});

describe("acceptGmailCandidateAction — Privacy Mode resolution", () => {
  it("uses canonical server candidate values and ignores client amount/merchant when Privacy Mode is on", async () => {
    mocks.getProfile.mockResolvedValue({ privacy_mode_enabled: true });
    mocks.getCandidate.mockResolvedValue(rawCandidate());

    const result = await acceptGmailCandidateAction({
      ...baseInput,
      amountMinor: 1,
      merchant: "Tampered merchant",
    });

    expect(mocks.getCandidate).toHaveBeenCalledWith(expect.objectContaining({ userId: "u1" }), "cand-1");
    expect(mocks.accept).toHaveBeenCalledWith(expect.objectContaining({ userId: "u1" }), {
      candidateId: "cand-1",
      accountId: "acc-id",
      categoryId: "cat-id",
      amountMinor: 2000,
      occurredAt: "2026-12-11",
      merchant: "asrin store",
      description: "Dinner",
    });
    expect(result).toEqual({ ok: true });
    expect(JSON.stringify(result)).not.toContain("asrin store");
    expect(JSON.stringify(result)).not.toContain("2000");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/cash-flow/review");
  });

  it("accepts masked submissions that omit client amount and merchant", async () => {
    mocks.getProfile.mockResolvedValue({ privacy_mode_enabled: true });
    mocks.getCandidate.mockResolvedValue(rawCandidate());

    const result = await acceptGmailCandidateAction(baseInput);

    expect(result).toEqual({ ok: true });
    expect(mocks.accept).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ amountMinor: 2000, merchant: "asrin store" }),
    );
  });

  it("returns a terminal not_found result when the masked candidate is not owned or missing", async () => {
    mocks.getProfile.mockResolvedValue({ privacy_mode_enabled: true });
    mocks.getCandidate.mockResolvedValue(null);

    const result = await acceptGmailCandidateAction(baseInput);

    expect(result).toMatchObject({
      ok: false,
      result: { status: "not_found" },
      message: expect.stringMatching(/already reviewed|no longer available/i),
    });
    expect(mocks.accept).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("returns a terminal explanation when a masked candidate has no usable amount", async () => {
    mocks.getProfile.mockResolvedValue({ privacy_mode_enabled: true });
    mocks.getCandidate.mockResolvedValue(rawCandidate({ normalized_amount_minor: null }));

    const result = await acceptGmailCandidateAction(baseInput);

    expect(result).toMatchObject({
      ok: false,
      result: { status: "not_acceptable" },
      message: expect.stringMatching(/doesn't include a usable amount/i),
    });
    expect(mocks.accept).not.toHaveBeenCalled();
  });

  it("passes client-supplied amount and merchant unchanged when Privacy Mode is off", async () => {
    mocks.getProfile.mockResolvedValue({ privacy_mode_enabled: false });

    const result = await acceptGmailCandidateAction({
      ...baseInput,
      amountMinor: 4500,
      merchant: "Edited merchant",
    });

    expect(mocks.getCandidate).not.toHaveBeenCalled();
    expect(mocks.accept).toHaveBeenCalledWith(expect.anything(), {
      candidateId: "cand-1",
      accountId: "acc-id",
      categoryId: "cat-id",
      amountMinor: 4500,
      occurredAt: "2026-12-11",
      merchant: "Edited merchant",
      description: "Dinner",
    });
    expect(result).toEqual({ ok: true });
  });

  it("rejects an unmasked submission that omits the amount", async () => {
    mocks.getProfile.mockResolvedValue({ privacy_mode_enabled: false });

    const result = await acceptGmailCandidateAction(baseInput);

    expect(result).toMatchObject({
      ok: false,
      result: { status: "create_failed" },
      message: expect.stringMatching(/enter an amount/i),
    });
    expect((result as { message?: string }).message).toMatch(/privacy mode changed/i);
    expect(mocks.accept).not.toHaveBeenCalled();
  });

  it("fails closed with a generic error if the profile lookup throws", async () => {
    mocks.getProfile.mockRejectedValue(new Error("db unavailable"));

    const result = await acceptGmailCandidateAction({ ...baseInput, amountMinor: 2000 });

    expect(result).toEqual({
      ok: false,
      message: "Couldn't save this transaction. Please try again.",
    });
    expect(mocks.accept).not.toHaveBeenCalled();
  });

  it("surfaces possible_duplicate from the domain layer with the match classification", async () => {
    mocks.getProfile.mockResolvedValue({ privacy_mode_enabled: false });
    const matchResult = {
      strength: "strong" as const,
      matchingCandidates: [{
        id: "c2",
        review_status: "accepted" as const,
        created_transaction_id: "txn-99",
        normalized_amount_minor: 2000,
        normalized_date: "2026-12-11",
        normalized_merchant: "asrin store",
        matched_identifiers: [{ type: "upi_ref" as const, value: "REF-999" }],
      }],
    };
    mocks.accept.mockResolvedValue({ status: "possible_duplicate", match: matchResult });

    const result = await acceptGmailCandidateAction({ ...baseInput, amountMinor: 2000 });

    expect(result).toEqual({ ok: false, possibleDuplicate: true, match: matchResult });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("forwards acknowledgedPossibleDuplicate to the domain layer", async () => {
    mocks.getProfile.mockResolvedValue({ privacy_mode_enabled: false });

    await acceptGmailCandidateAction({
      ...baseInput,
      amountMinor: 2000,
      acknowledgedPossibleDuplicate: true,
    });

    expect(mocks.accept).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ acknowledgedPossibleDuplicate: true }),
    );
  });

  it("surfaces lookup_unavailable from the domain layer as lookupUnavailable: true (DE08-B-6)", async () => {
    mocks.getProfile.mockResolvedValue({ privacy_mode_enabled: false });
    mocks.accept.mockResolvedValue({ status: "lookup_unavailable" });

    const result = await acceptGmailCandidateAction({ ...baseInput, amountMinor: 2000 });

    expect(result).toEqual({ ok: false, lookupUnavailable: true });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("forwards acknowledgedLookupUnavailable to the domain layer (DE08-B-6)", async () => {
    mocks.getProfile.mockResolvedValue({ privacy_mode_enabled: false });

    await acceptGmailCandidateAction({
      ...baseInput,
      amountMinor: 2000,
      acknowledgedLookupUnavailable: true,
    });

    expect(mocks.accept).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ acknowledgedLookupUnavailable: true }),
    );
  });
});
