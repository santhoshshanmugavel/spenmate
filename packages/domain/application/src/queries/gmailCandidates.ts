import type { GmailCandidateRow, GmailCandidateReviewStatus } from "@spencare/domain-infra";
import { getGmailCandidateById as getGmailCandidateByIdRepo, listGmailCandidates } from "@spencare/domain-infra";
import type { AuthContext } from "../types.js";

export async function listGmailCandidatesByStatus(
  ctx: AuthContext,
  reviewStatus?: GmailCandidateReviewStatus,
): Promise<GmailCandidateRow[]> {
  return listGmailCandidates(ctx.serviceRoleSupabase, ctx.userId, reviewStatus);
}

export async function getGmailCandidateById(
  ctx: AuthContext,
  candidateId: string,
): Promise<GmailCandidateRow | null> {
  return getGmailCandidateByIdRepo(ctx.serviceRoleSupabase, ctx.userId, candidateId);
}
