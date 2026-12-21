import { describe, it, expect, vi } from "vitest";
import type { TypedSupabaseClient, GmailCandidateRow } from "@spencare/domain-infra";
import type { AuthContext } from "../types.js";

vi.mock("@spencare/domain-infra", () => ({
  listGmailCandidates: vi.fn(),
}));

import { listGmailCandidates } from "@spencare/domain-infra";
import { listGmailCandidatesByStatus } from "./gmailCandidates.js";

function makeCtx(): AuthContext {
  return {
    userId: "user-1",
    email: "user@example.com",
    supabase: {} as TypedSupabaseClient,
    serviceRoleSupabase: {} as TypedSupabaseClient,
  };
}

const pendingRow: GmailCandidateRow = {
  id: "cand-1",
  user_id: "user-1",
  gmail_message_id: "msg-1",
  gmail_thread_id: null,
  gmail_attachment_id: "",
  sender: "hdfcbank.com",
  received_at: null,
  extracted_at: "2026-12-20T00:00:00Z",
  parser_version: "gmailEmail@1.0.0",
  candidate_type: "transaction",
  direction: "expense",
  account_id: null,
  normalized_amount_minor: 2000,
  currency: "INR",
  normalized_date: "2026-12-11",
  normalized_merchant: "asrin store",
  reference_id: null,
  confidence_score: 0.8,
  account_match_required: true,
  extraction_warnings: {},
  review_status: "pending",
  created_transaction_id: null,
  duplicate_of_transaction_id: null,
  acceptance_locked_at: null,
  created_at: "2026-12-20T00:00:00Z",
  updated_at: "2026-12-20T00:00:00Z",
};

describe("listGmailCandidatesByStatus", () => {
  it("delegates to listGmailCandidates with the service-role client and userId", async () => {
    vi.mocked(listGmailCandidates).mockResolvedValue([pendingRow]);
    const ctx = makeCtx();
    const result = await listGmailCandidatesByStatus(ctx, "pending");
    expect(result).toEqual([pendingRow]);
    expect(listGmailCandidates).toHaveBeenCalledWith(ctx.serviceRoleSupabase, "user-1", "pending");
  });

  it("passes undefined reviewStatus when omitted", async () => {
    vi.mocked(listGmailCandidates).mockResolvedValue([]);
    const ctx = makeCtx();
    await listGmailCandidatesByStatus(ctx);
    expect(listGmailCandidates).toHaveBeenCalledWith(ctx.serviceRoleSupabase, "user-1", undefined);
  });
});
