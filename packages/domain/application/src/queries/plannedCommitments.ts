import {
  createPlannedCommitment,
  updatePlannedCommitment,
  deletePlannedCommitment,
  getPlannedCommitment,
  listPlannedCommitments,
  listUpcomingOccurrences,
  markOccurrencePaid,
  markOccurrencePaidNoTransaction,
  skipOccurrence,
  setCommitmentStatus,
  getOccurrence,
  insertPlannedCommitmentOccurrence,
  callPayCommitmentOccurrenceAtomic,
  callReserveCommitmentOccurrence,
  type PlannedCommitmentRow,
  type PlannedCommitmentOccurrenceRow,
  type PlannedCommitmentOccurrenceWithCommitment,
  type CreatePlannedCommitmentPatch,
  type UpdatePlannedCommitmentPatch,
} from "@spencare/domain-infra";
import { predictNextOccurrence, projectOccurrenceDates, type RecurrenceInterval, type PaymentFrequency } from "@spencare/domain-core";
import { mapTransactionErrorMessage } from "../commands/transactionErrors.js";
import type { AuthContext } from "../types.js";

/**
 * Supabase/Postgrest errors from `if (error) throw error` are plain parsed-JSON
 * objects, never `instanceof Error` (no caller here uses `.throwOnError()`) --
 * `String(e)` on one of those stringifies to the useless literal `"[object
 * Object]"`, silently defeating every `mapTransactionErrorMessage` substring
 * check below. Same root cause already fixed in `commands/budgets.ts`/
 * `commands/bills.ts`'s own `extractErrorMessage`; mirrored here rather than
 * widening `transactionErrors.ts`'s shared `mapTransactionError` helper, which
 * other callers still rely on unchanged.
 */
function extractErrorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "object" && e !== null && "message" in e && typeof (e as { message: unknown }).message === "string") {
    return (e as { message: string }).message;
  }
  return String(e);
}

export type {
  PlannedCommitmentRow,
  PlannedCommitmentOccurrenceRow,
  PlannedCommitmentOccurrenceWithCommitment,
  CreatePlannedCommitmentPatch,
  UpdatePlannedCommitmentPatch,
};

export async function getPlannedCommitmentById(
  ctx: AuthContext,
  commitmentId: string,
): Promise<PlannedCommitmentRow | null> {
  return getPlannedCommitment(ctx.supabase, ctx.userId, commitmentId);
}

export async function listCommitments(ctx: AuthContext): Promise<PlannedCommitmentRow[]> {
  return listPlannedCommitments(ctx.supabase, ctx.userId);
}

export async function listUpcoming(
  ctx: AuthContext,
  options: { limit?: number; dueBefore?: string } = {},
): Promise<PlannedCommitmentOccurrenceWithCommitment[]> {
  return listUpcomingOccurrences(ctx.supabase, ctx.userId, options);
}

export async function addCommitment(
  ctx: AuthContext,
  patch: CreatePlannedCommitmentPatch,
): Promise<PlannedCommitmentRow> {
  // autoProtectEnabled requires a saving cadence; clear if not applicable
  const autoProtectEnabled = !!(patch.autoProtectEnabled && patch.savingCadence && patch.savingAmountMinor);
  try {
    return await createPlannedCommitment(ctx.supabase, ctx.userId, {
      ...patch,
      autoProtectEnabled,
    });
  } catch (e) {
    // Database/Security ownership trigger (enforce_planned_commitment_category_merchant_ownership)
    // raises bare codes like `category_not_found`/`merchant_identity_not_found`; map them to a
    // user-safe sentence before they reach a Server Action's raw e.message, same as
    // transactions.ts/bills.ts/budgets.ts already do for their own RPC/repo errors.
    const msg = extractErrorMessage(e);
    throw new Error(mapTransactionErrorMessage(msg, "Couldn't create the commitment. Try again."));
  }
}

export async function editCommitment(
  ctx: AuthContext,
  commitmentId: string,
  patch: UpdatePlannedCommitmentPatch,
): Promise<PlannedCommitmentRow> {
  try {
    return await updatePlannedCommitment(ctx.supabase, ctx.userId, commitmentId, patch);
  } catch (e) {
    const msg = extractErrorMessage(e);
    throw new Error(mapTransactionErrorMessage(msg, "Couldn't save your changes. Try again."));
  }
}

export async function removeCommitment(ctx: AuthContext, commitmentId: string): Promise<void> {
  return deletePlannedCommitment(ctx.supabase, ctx.userId, commitmentId);
}

export async function payOccurrence(
  ctx: AuthContext,
  occurrenceId: string,
  transactionId: string,
): Promise<PlannedCommitmentOccurrenceRow> {
  return markOccurrencePaid(ctx.supabase, ctx.userId, occurrenceId, transactionId);
}

export async function markOccurrencePaidManually(
  ctx: AuthContext,
  occurrenceId: string,
): Promise<PlannedCommitmentOccurrenceRow> {
  return markOccurrencePaidNoTransaction(ctx.supabase, ctx.userId, occurrenceId);
}

export async function skipCommitmentOccurrence(
  ctx: AuthContext,
  occurrenceId: string,
): Promise<PlannedCommitmentOccurrenceRow> {
  return skipOccurrence(ctx.supabase, ctx.userId, occurrenceId);
}

export async function reserveForOccurrence(
  ctx: AuthContext,
  occurrenceId: string,
  additionalMinor: number,
): Promise<PlannedCommitmentOccurrenceRow> {
  // Uses reserve_commitment_occurrence RPC (migration 20261122000005) which
  // acquires pg_advisory_xact_lock on the reserve_account_id, serializing
  // with Smart Save and CC RPCs.
  try {
    await callReserveCommitmentOccurrence(
      ctx.supabase, ctx.userId, occurrenceId, additionalMinor,
    );
  } catch (e) {
    // PostgREST errors are plain objects, not Errors, so the web actions'
    // `instanceof Error` check would replace the reason with a generic one.
    if ((e as { code?: unknown } | null)?.code === "P0007") {
      throw new Error("There isn't enough available balance in the reserve account to protect that amount.");
    }
    throw e;
  }
  // Fetch the full row so callers receive the same shape as before.
  const updated = await getOccurrence(ctx.supabase, ctx.userId, occurrenceId);
  if (!updated) throw new Error("occurrence_not_found");
  return updated;
}

export async function pauseCommitment(
  ctx: AuthContext,
  commitmentId: string,
): Promise<PlannedCommitmentRow> {
  return setCommitmentStatus(ctx.supabase, ctx.userId, commitmentId, "paused");
}

export async function resumeCommitment(
  ctx: AuthContext,
  commitmentId: string,
): Promise<PlannedCommitmentRow> {
  return setCommitmentStatus(ctx.supabase, ctx.userId, commitmentId, "active");
}

/**
 * Atomically pay a commitment occurrence via a SECURITY DEFINER RPC:
 *   1. Create the expense transaction (bank, cash, or credit_card; Phase 28 handles all types).
 *   2. Mark the occurrence as paid.
 *   3. Insert the next occurrence if nextDueDate is provided.
 * Returns the transaction id and next due date.
 */
export async function payCommitmentOccurrenceAtomic(
  ctx: AuthContext,
  params: {
    occurrenceId: string;
    commitmentId: string;
    accountId: string;
    categoryId: string;
    amountMinor: number;
    itemName: string;
    occurredAt: string; // ISO date or datetime; slice to YYYY-MM-DD
    nextDueDate: string | null;
  },
): Promise<{ transactionId: string; nextDueDate: string | null }> {
  return callPayCommitmentOccurrenceAtomic(ctx.supabase, {
    ...params,
    userId: ctx.userId,
    occurredAt: params.occurredAt.slice(0, 10),
  });
}

export async function getCommitmentOccurrence(
  ctx: AuthContext,
  occurrenceId: string,
): Promise<PlannedCommitmentOccurrenceRow | null> {
  return getOccurrence(ctx.supabase, ctx.userId, occurrenceId);
}

/**
 * After an occurrence is marked as paid, generate the next upcoming occurrence.
 * Uses projectOccurrenceDates with the canonical payment_day_rule for non-cascading
 * month-boundary safe date math. Prevents Jan 31 -> Feb 28 -> Mar 28 (chaining bug).
 * Respects tenure_type=end_date; n_payments tenure is not automatically tracked here.
 * Returns the newly created occurrence, or null if the commitment is complete/one-time.
 */
export async function advanceCommitmentOccurrence(
  ctx: AuthContext,
  commitmentId: string,
  paidDueDate: string,
): Promise<PlannedCommitmentOccurrenceRow | null> {
  const commitment = await getPlannedCommitment(ctx.supabase, ctx.userId, commitmentId);
  if (!commitment || commitment.status !== "active" || commitment.deleted_at != null) return null;

  // one_time commitments have no next occurrence
  if ((commitment.payment_frequency as string) === "one_time") return null;

  // Compute next date using canonical payment_day_rule (non-cascading for month-based frequencies).
  const dayAfterPaid = (() => {
    const d = new Date(paidDueDate + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
  })();
  const nextDates = projectOccurrenceDates(
    paidDueDate,
    commitment.payment_frequency as PaymentFrequency,
    dayAfterPaid,
    "2100-01-01",
    (commitment as { payment_day_rule?: number | null }).payment_day_rule ?? undefined,
  );
  // Fallback to chaining for non-month-based frequencies (daily, weekly, biweekly)
  const nextDate = nextDates[0] ?? predictNextOccurrence(paidDueDate, commitment.payment_frequency as RecurrenceInterval);
  if (!nextDate) return null;

  // Respect end_date tenure
  if (commitment.tenure_type === "end_date" && commitment.tenure_end_date) {
    if (nextDate > commitment.tenure_end_date) {
      await setCommitmentStatus(ctx.supabase, ctx.userId, commitmentId, "completed");
      return null;
    }
  }

  // Respect n_payments tenure: count paid occurrences (current payment already marked paid)
  if (commitment.tenure_type === "n_payments" && commitment.tenure_payments != null) {
    const { count } = await ctx.supabase
      .from("planned_commitment_occurrences")
      .select("id", { count: "exact", head: true })
      .eq("commitment_id", commitmentId)
      .eq("status", "paid");
    if ((count ?? 0) >= commitment.tenure_payments) {
      await setCommitmentStatus(ctx.supabase, ctx.userId, commitmentId, "completed");
      return null;
    }
  }

  // Guard: don't create a duplicate occurrence for the same due_date
  const { data: existing } = await ctx.supabase
    .from("planned_commitment_occurrences")
    .select("id")
    .eq("commitment_id", commitmentId)
    .eq("due_date", nextDate)
    .eq("status", "upcoming")
    .maybeSingle();
  if (existing) return null;

  const nextOcc = await insertPlannedCommitmentOccurrence(ctx.supabase, ctx.userId, {
    commitmentId,
    dueDate: nextDate,
    amountMinor: commitment.amount_minor,
  });

  // Keep commitment.next_payment_date in sync
  await updatePlannedCommitment(ctx.supabase, ctx.userId, commitmentId, { nextPaymentDate: nextDate });

  return nextOcc;
}
