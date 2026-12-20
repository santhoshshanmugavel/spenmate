"use server";

import { revalidatePath } from "next/cache";
import {
  acceptGmailCandidate,
  rejectGmailCandidate,
  listGmailCandidatesByStatus,
  type AcceptGmailCandidateInput,
  type AcceptGmailCandidateResult,
  type GmailCandidateRow,
  type AuthContext,
} from "@spencare/domain-application";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";

async function requireAuthContext(): Promise<AuthContext> {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated.");
  return {
    userId: user.id,
    email: user.email ?? "",
    supabase,
    serviceRoleSupabase: createServiceRoleSupabaseClient(),
  };
}

export async function listPendingGmailCandidatesAction(): Promise<GmailCandidateRow[]> {
  const ctx = await requireAuthContext();
  return listGmailCandidatesByStatus(ctx, "pending");
}

export async function rejectGmailCandidateAction(
  candidateId: string,
): Promise<{ ok: boolean; message?: string }> {
  const ctx = await requireAuthContext();
  const result = await rejectGmailCandidate(ctx, candidateId);
  if (!result) {
    return { ok: false, message: "Candidate not found or already reviewed." };
  }
  revalidatePath("/cash-flow/review");
  return { ok: true };
}

export async function acceptGmailCandidateAction(
  input: Omit<AcceptGmailCandidateInput, never>,
): Promise<{ ok: boolean; result?: AcceptGmailCandidateResult; message?: string }> {
  const ctx = await requireAuthContext();
  try {
    const result = await acceptGmailCandidate(ctx, input);
    if (result.status === "created") {
      revalidatePath("/cash-flow/review");
      revalidatePath("/cash-flow/transactions");
      revalidatePath("/cash-flow");
      return { ok: true, result };
    }
    if (result.status === "already_accepted") {
      return { ok: true, result };
    }
    const errorMessage =
      result.status === "create_failed"
        ? result.message
        : result.status === "not_acceptable"
          ? result.reason
          : "Could not save.";
    return { ok: false, result, message: errorMessage };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "An error occurred." };
  }
}
