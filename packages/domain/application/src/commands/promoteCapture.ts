/**
 * ATC Phase 3 — promote a capture_events row (status=extracted) to a
 * capture_candidates row so the user can review it in the web UI.
 *
 * Called inline by processCaptureEvent immediately after extraction.
 * Idempotent: if the event already has a promoted_candidate_id, returns
 * the existing candidate without inserting a duplicate.
 */

import {
  insertCaptureCandidate,
  updateCaptureEventStatus,
  findTransferCounterpart,
  linkTransferPair,
  type CaptureEventRow,
} from "@spencare/domain-infra";
import type { TypedSupabaseClient } from "@spencare/domain-infra";

/**
 * Fuzzy-matches bank name + account hint against user's accounts.
 * Returns the matching account_id, or null if ambiguous / not found.
 */
async function matchAccount(
  serviceClient: TypedSupabaseClient,
  userId: string,
  bank: string | null,
  accountHint: string | null,
): Promise<string | null> {
  if (!bank && !accountHint) return null;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: accounts } = await (serviceClient as any)
    .from("accounts")
    .select("id, name")
    .eq("user_id", userId)
    .eq("is_archived", false);

  if (!accounts?.length) return null;

  const bankNorm = bank?.toLowerCase() ?? "";
  // "**8584" → "8584"
  const hintDigits = accountHint?.replace(/\*/g, "") ?? "";

  const rows = accounts as Array<{ id: string; name: string }>;
  const matches = rows.filter((a) => {
    const n = a.name.toLowerCase();
    const bankMatch = bankNorm && (n.includes(bankNorm) || bankNorm.includes(n.split(" ")[0]!));
    const hintMatch = hintDigits.length >= 4 && n.includes(hintDigits);
    return bankMatch || hintMatch;
  });

  if (matches.length === 1) return matches[0]!.id;

  // Multiple bank matches — narrow by account hint
  if (matches.length > 1 && hintDigits.length >= 4) {
    const hintNarrow = matches.filter((a) => a.name.toLowerCase().includes(hintDigits));
    if (hintNarrow.length === 1) return hintNarrow[0]!.id;
  }

  return null; // ambiguous — user picks during review
}

export async function promoteCaptureEvent(
  serviceClient: TypedSupabaseClient,
  event: CaptureEventRow,
): Promise<string | null> {
  // Idempotency: already promoted.
  if (event.promoted_candidate_id) return event.promoted_candidate_id;

  const accountId = await matchAccount(
    serviceClient,
    event.user_id,
    event.extracted_bank ?? null,
    event.extracted_account_hint ?? null,
  );

  const candidate = await insertCaptureCandidate(serviceClient, {
    userId: event.user_id,
    captureEventId: event.id,
    direction: event.extracted_type,
    amountMinor: event.extracted_amount_minor,
    currency: event.extracted_currency ?? "INR",
    occurredAt: event.extracted_occurred_at ?? null,
    dateSource: event.extracted_occurred_at ? "parser_extracted" : undefined,
    merchant: event.extracted_merchant ?? null,
    bank: event.extracted_bank ?? null,
    accountHint: event.extracted_account_hint ?? null,
    accountId,
  });

  if (!candidate) {
    // Duplicate insert (race): fetch by event id not needed; caller will retry.
    return null;
  }

  await updateCaptureEventStatus(serviceClient, event.id, "promoted", {
    promotedCandidateId: candidate.id,
  });

  // Self-transfer detection: look for a counterpart with opposite direction,
  // same amount, within the last 30 min.
  if (candidate.direction && candidate.amount_minor != null) {
    const counterpart = await findTransferCounterpart(
      serviceClient,
      event.user_id,
      candidate.amount_minor,
      candidate.direction,
      candidate.id,
    );
    if (counterpart) {
      // HIGH confidence when both have account_id; MEDIUM otherwise
      const confidence = accountId && counterpart.account_id ? 0.9 : 0.6;
      await linkTransferPair(serviceClient, candidate.id, counterpart.id, confidence);
    }
  }

  return candidate.id;
}
