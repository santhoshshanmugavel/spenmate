"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  acceptGmailCandidate,
  rejectGmailCandidate,
  recordIdentifierSeparation,
  getGmailCandidateById,
  getProfile,
  type AcceptGmailCandidateInput,
  type AcceptGmailCandidateResult,
  type AuthContext,
  type ReferenceMatchResult,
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

export async function rejectGmailCandidateAction(
  candidateId: string,
): Promise<{ ok: boolean; message?: string }> {
  try {
    const ctx = await requireAuthContext();
    const result = await rejectGmailCandidate(ctx, candidateId);
    if (!result) {
      return { ok: false, message: "This item was already reviewed or is no longer available." };
    }
    revalidatePath("/cash-flow/review");
    return { ok: true };
  } catch {
    return { ok: false, message: "Couldn't dismiss this item. Please try again." };
  }
}

/**
 * Accepts a pending Gmail candidate.
 *
 * When Privacy Mode is enabled the client never receives the extracted amount
 * or merchant, so the server resolves those canonical values from the
 * authenticated user's pending candidate row (ignoring any client-supplied
 * values) and passes them to the unchanged `acceptGmailCandidate` domain
 * command / atomic RPC. When Privacy Mode is off the client-supplied values are
 * used exactly as before.
 */
export type AcceptGmailCandidateActionResult =
  | { ok: true }
  | { ok: false; possibleDuplicate?: false; duplicateBlocked?: never; lookupUnavailable?: never; result?: AcceptGmailCandidateResult; message?: string }
  | { ok: false; possibleDuplicate: true; duplicateBlocked?: never; lookupUnavailable?: never; match: ReferenceMatchResult }
  | {
      ok: false;
      possibleDuplicate?: never;
      duplicateBlocked: true;
      lookupUnavailable?: never;
      conflictingCandidateId: string;
      conflictingTransactionId: string | null;
      identifierType: string;
      keyId: string;
    }
  | {
      /**
       * Duplicate lookup infrastructure was temporarily unavailable (STATE D).
       * The candidate was NOT accepted. The UI should surface the warning and
       * allow the user to proceed with acknowledgedLookupUnavailable=true.
       */
      ok: false;
      lookupUnavailable: true;
      possibleDuplicate?: never;
      duplicateBlocked?: never;
    };

export async function acceptGmailCandidateAction(
  input: Omit<AcceptGmailCandidateInput, "amountMinor" | "merchant"> & {
    amountMinor?: number;
    merchant?: string | null;
    acknowledgedPossibleDuplicate?: boolean;
  },
): Promise<AcceptGmailCandidateActionResult> {
  try {
    const ctx = await requireAuthContext();
    const profile = await getProfile(ctx);
    const masked = profile?.privacy_mode_enabled ?? false;

    let resolvedInput: AcceptGmailCandidateInput;
    if (masked) {
      const candidate = await getGmailCandidateById(ctx, input.candidateId);
      if (!candidate) {
        return {
          ok: false,
          result: { status: "not_found" },
          message: "This item was already reviewed or is no longer available.",
        };
      }
      const amountMinor = candidate.normalized_amount_minor;
      if (amountMinor == null || !Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
        const reason =
          "This item doesn't include a usable amount. Turn off Privacy Mode to review it, or dismiss it.";
        return { ok: false, result: { status: "not_acceptable", reason }, message: reason };
      }
      resolvedInput = {
        candidateId: candidate.id,
        accountId: input.accountId,
        categoryId: input.categoryId,
        amountMinor,
        occurredAt: input.occurredAt,
        merchant: candidate.normalized_merchant,
        description: input.description ?? null,
        acknowledgedPossibleDuplicate: input.acknowledgedPossibleDuplicate,
        acknowledgedLookupUnavailable: input.acknowledgedLookupUnavailable,
      };
    } else {
      if (typeof input.amountMinor !== "number") {
        const message =
          "Enter an amount. If Privacy Mode changed, refresh the page to load the latest details.";
        return {
          ok: false,
          result: { status: "create_failed", message },
          message,
        };
      }
      resolvedInput = {
        candidateId: input.candidateId,
        accountId: input.accountId,
        categoryId: input.categoryId,
        amountMinor: input.amountMinor,
        occurredAt: input.occurredAt,
        merchant: input.merchant ?? null,
        description: input.description ?? null,
        acknowledgedPossibleDuplicate: input.acknowledgedPossibleDuplicate,
        acknowledgedLookupUnavailable: input.acknowledgedLookupUnavailable,
      };
    }

    const result = await acceptGmailCandidate(ctx, resolvedInput);
    if (result.status === "created") {
      revalidatePath("/cash-flow/review");
      revalidatePath("/cash-flow/transactions");
      revalidatePath("/cash-flow");
      // Do not serialize the created transaction/candidate back to the client;
      // the sheet only needs the success outcome and revalidated server state.
      return { ok: true };
    }
    if (result.status === "possible_duplicate") {
      // Surface the match classification to the UI; the client can show a warning
      // and resubmit with acknowledgedPossibleDuplicate=true if the user proceeds.
      return { ok: false, possibleDuplicate: true, match: result.match };
    }
    if (result.status === "duplicate_blocked") {
      // Canonical identifier enforcement prevented this acceptance. Surface enough
      // context for the UI to link to the conflicting candidate, but never expose
      // raw DB internals (account IDs, amounts, etc.) outside the authenticated user's own data.
      return {
        ok: false,
        duplicateBlocked: true,
        conflictingCandidateId: result.conflictingCandidateId,
        conflictingTransactionId: result.conflictingTransactionId,
        identifierType: result.identifierType,
        keyId: result.keyId,
      };
    }
    if (result.status === "lookup_unavailable") {
      // Duplicate lookup infrastructure was temporarily unavailable (STATE D).
      // Surface the warning to the UI without exposing any technical detail.
      return { ok: false, lookupUnavailable: true };
    }
    const errorMessage =
      result.status === "create_failed"
        ? result.message
        : result.status === "not_acceptable"
          ? /candidate is already/i.test(result.reason)
            ? "This item has already been reviewed. Refresh to see its latest status."
            : result.reason
          : "This item was already reviewed or is no longer available.";
    return { ok: false, result, message: errorMessage };
  } catch {
    return { ok: false, message: "Couldn't save this transaction. Please try again." };
  }
}

export type RecordIdentifierSeparationActionResult =
  | { ok: true }
  | { ok: false; message: string };

const separationInputSchema = z.object({
  keyId: z.string().uuid(),
  candidateA: z.string().uuid(),
  candidateB: z.string().uuid(),
});

export async function recordIdentifierSeparationAction(input: {
  keyId: string;
  candidateA: string;
  candidateB: string;
}): Promise<RecordIdentifierSeparationActionResult> {
  try {
    const parsed = separationInputSchema.safeParse(input);
    if (!parsed.success) return { ok: false, message: "Invalid input." };
    const ctx = await requireAuthContext();
    const result = await recordIdentifierSeparation(ctx, {
      keyId: parsed.data.keyId,
      candidateA: parsed.data.candidateA,
      candidateB: parsed.data.candidateB,
    });
    if (result.status === "recorded") return { ok: true };
    if (result.status === "not_found") return { ok: false, message: "Item no longer available." };
    if (result.status === "invalid_pair") return { ok: false, message: "Cannot separate a candidate from itself." };
    if (result.status === "not_associated") return { ok: false, message: "This payment reference doesn't match either entry. Please try again." };
    return { ok: false, message: result.message };
  } catch {
    return { ok: false, message: "Couldn't record this. Please try again." };
  }
}
