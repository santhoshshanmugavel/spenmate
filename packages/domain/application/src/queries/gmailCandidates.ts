import type { GmailCandidateRow, GmailCandidateReviewStatus } from "@spencare/domain-infra";
import { listGmailCandidates } from "@spencare/domain-infra";
import type { AuthContext } from "../types.js";

export async function listGmailCandidatesByStatus(
  ctx: AuthContext,
  reviewStatus?: GmailCandidateReviewStatus,
): Promise<GmailCandidateRow[]> {
  return listGmailCandidates(ctx.serviceRoleSupabase, ctx.userId, reviewStatus);
}
