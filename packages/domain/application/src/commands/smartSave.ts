import { Money, calculateSmartSaveContribution, type SmartSaveConfig, type SmartSaveTier } from "@spencare/domain-core";
import {
  findSmartSaveAllocationByTransaction,
  findReversedSmartSaveAllocationId,
  getSmartSaveConfig,
  checkSmartSaveExclusion,
  isAccountSelectedForSmartSave,
  callCaptureSmartSave,
  callReleaseSmartSave,
  getPendingCaptureRetries,
  getAccount,
  getSmartSaveEvent,
  markOutboxDone,
  markOutboxDeadLetter,
  releaseOutboxClaim,
  countReversedSmartSaveEvents,
  callRecaptureSmartSave,
  type SmartSaveAllocationRow,
  type SmartSaveConfigRow,
  type SmartSaveTierJson,
  type ClaimedOutboxJob,
} from "@spencare/domain-infra";
import type { AuthContext } from "../types.js";

const MAX_OUTBOX_ATTEMPTS = 5;

/** Convert a DB tier (number fields) to the domain type (bigint fields). */
function parseTier(t: SmartSaveTierJson): SmartSaveTier {
  return {
    minAmountMinor: BigInt(t.minAmountMinor),
    maxAmountMinor: t.maxAmountMinor != null ? BigInt(t.maxAmountMinor) : null,
    roundUpToMinor: BigInt(t.roundUpToMinor),
    fixedContributionMinor: BigInt(t.fixedContributionMinor),
    percentageNumerator: BigInt(t.percentageNumerator),
    percentageDenominator: BigInt(t.percentageDenominator),
  };
}

/** Convert a DB config row to the domain type for calculation. */
export function parseSmartSaveConfig(row: SmartSaveConfigRow): SmartSaveConfig {
  return {
    currency: row.currency,
    exclusionThresholdMinor: BigInt(row.exclusion_threshold_minor),
    tiers: row.tiers.map(parseTier),
  };
}

/** Serialize a SmartSaveConfig back to a plain object for JSONB storage. */
function serializeConfigSnapshot(config: SmartSaveConfig): Record<string, unknown> {
  return {
    currency: config.currency,
    exclusionThresholdMinor: Number(config.exclusionThresholdMinor),
    tiers: config.tiers.map((t) => ({
      minAmountMinor: Number(t.minAmountMinor),
      maxAmountMinor: t.maxAmountMinor != null ? Number(t.maxAmountMinor) : null,
      roundUpToMinor: Number(t.roundUpToMinor),
      fixedContributionMinor: Number(t.fixedContributionMinor),
      percentageNumerator: Number(t.percentageNumerator),
      percentageDenominator: Number(t.percentageDenominator),
    })),
  };
}

/**
 * Core capture logic without retry processing. Used by both captureExpenseSmartSave
 * (which adds retry) and processFailedCaptureRetries (which must not recurse).
 */
async function _captureTransaction(
  ctx: AuthContext,
  transactionId: string,
  accountId: string,
  amountMinor: number,
  currency: string,
): Promise<SmartSaveAllocationRow | null> {
  const configRow = await getSmartSaveConfig(ctx.supabase, ctx.userId, currency);
  if (!configRow || !configRow.is_enabled) return null;

  const account = await getAccount(ctx.supabase, ctx.userId, accountId);
  if (!account || account.type !== "bank") return null;

  const isAccountSelected = await isAccountSelectedForSmartSave(ctx.supabase, ctx.userId, accountId, configRow.id);
  if (!isAccountSelected) return null;

  const isExcluded = await checkSmartSaveExclusion(ctx.supabase, ctx.userId, transactionId);
  if (isExcluded) return null;

  const existing = await findSmartSaveAllocationByTransaction(ctx.supabase, ctx.userId, transactionId);
  if (existing) return existing;

  const config = parseSmartSaveConfig(configRow);
  const amount = Money.fromMinorUnits(BigInt(amountMinor), currency);
  const contribution = calculateSmartSaveContribution(amount, config);
  if (!contribution) return null;

  // capture_smart_save (P0006) rejects when ANY allocation row exists for this transaction,
  // including reversed rows. Route to recapture, which UPDATEs the reversed row in-place.
  const reversedAllocId = await findReversedSmartSaveAllocationId(ctx.supabase, ctx.userId, transactionId);
  if (reversedAllocId) {
    const reversedCount = await countReversedSmartSaveEvents(ctx.supabase, ctx.userId, reversedAllocId);
    await callRecaptureSmartSave(ctx.supabase, ctx.userId, {
      transactionId,
      contributionMinor: Number(contribution.amountMinorUnits),
      configSnapshot: serializeConfigSnapshot(config),
      currency,
      idempotencyKey: `recapture:${transactionId}:${reversedCount}`,
    });
    return findSmartSaveAllocationByTransaction(ctx.supabase, ctx.userId, transactionId);
  }

  await callCaptureSmartSave(ctx.supabase, ctx.userId, {
    transactionId,
    contributionMinor: Number(contribution.amountMinorUnits),
    configSnapshot: serializeConfigSnapshot(config),
    currency,
    accountId,
    idempotencyKey: `capture:${transactionId}`,
  });

  return findSmartSaveAllocationByTransaction(ctx.supabase, ctx.userId, transactionId);
}

/**
 * Processes capture_failed events that have no allocation yet.
 * Best-effort — individual retry failures are swallowed; they will be retried on the
 * next call to captureExpenseSmartSave or a direct call to this function.
 *
 * Exported so callers can trigger recovery independently (e.g. from a settings
 * action or a cron route) without requiring a new expense to be created.
 */
export async function processFailedCaptureRetries(ctx: AuthContext, currency: string): Promise<void> {
  const retries = await getPendingCaptureRetries(ctx.supabase, ctx.userId, currency).catch(() => []);
  for (const r of retries) {
    await _captureTransaction(ctx, r.transactionId, r.accountId, r.amountMinor, currency).catch(() => {});
  }
}

/**
 * First vertical slice: eligible bank/cash expense → Smart Save virtual allocation.
 *
 * Returns the allocation row on success, null when the transaction is ineligible.
 * Never throws for ineligibility — only propagates unexpected DB errors.
 *
 * Idempotent: a second call for the same transactionId returns the existing allocation.
 * Retry: previously failed captures (logged via logSmartSaveCaptureFailure) are retried
 * lazily before each new capture attempt.
 *
 * MUST NOT debit any account balance or create a transaction row.
 */
export async function captureExpenseSmartSave(
  ctx: AuthContext,
  transactionId: string,
  accountId: string,
  amountMinor: number,
  currency: string,
): Promise<SmartSaveAllocationRow | null> {
  // Lazily retry any previously failed captures before processing the new one.
  await processFailedCaptureRetries(ctx, currency);
  return _captureTransaction(ctx, transactionId, accountId, amountMinor, currency);
}

/**
 * Re-captures a Smart Save contribution for a transaction whose prior allocation
 * was reversed (e.g. after an amount edit). Mirrors captureExpenseSmartSave but
 * calls the recapture_smart_save RPC instead, which requires an existing reversed
 * allocation row (unique constraint: one row per source_transaction_id).
 *
 * Returns null when ineligible (config disabled, non-bank/cash account, no contribution
 * computed, or no reversed allocation exists).  Never throws for ineligibility.
 */
export async function recaptureExpenseSmartSave(
  ctx: AuthContext,
  transactionId: string,
  accountId: string,
  amountMinor: number,
  currency: string,
): Promise<SmartSaveAllocationRow | null> {
  const configRow = await getSmartSaveConfig(ctx.supabase, ctx.userId, currency);
  if (!configRow || !configRow.is_enabled) return null;

  const account = await getAccount(ctx.supabase, ctx.userId, accountId);
  if (!account || account.type !== "bank") return null;

  const isAccountSelected = await isAccountSelectedForSmartSave(ctx.supabase, ctx.userId, accountId, configRow.id);
  if (!isAccountSelected) return null;

  const config = parseSmartSaveConfig(configRow);
  const amount = Money.fromMinorUnits(BigInt(amountMinor), currency);
  const contribution = calculateSmartSaveContribution(amount, config);
  if (!contribution) return null;

  // Find the reversed allocation to get its ID for idempotency key computation.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: reversedRow, error } = await (ctx.supabase as any)
    .from("smart_save_allocations")
    .select("id")
    .eq("source_transaction_id", transactionId)
    .eq("user_id", ctx.userId)
    .eq("status", "reversed")
    .maybeSingle();
  if (error || !reversedRow) return null;

  const reversedCount = await countReversedSmartSaveEvents(ctx.supabase, ctx.userId, reversedRow.id);

  await callRecaptureSmartSave(ctx.supabase, ctx.userId, {
    transactionId,
    contributionMinor: Number(contribution.amountMinorUnits),
    configSnapshot: serializeConfigSnapshot(config),
    currency,
    idempotencyKey: `recapture:${transactionId}:${reversedCount}`,
  });

  return findSmartSaveAllocationByTransaction(ctx.supabase, ctx.userId, transactionId);
}

/**
 * Process one claimed outbox job end-to-end.
 *
 * Calls _captureTransaction for the job's transaction, then marks the outbox
 * row done, dead-lettered, or released (back to 'failed' with backoff) based
 * on the outcome.  Stale workers are protected by the claim_token ownership
 * check inside mark_outbox_done and mark_outbox_dead_letter.
 *
 * serviceCtx must have serviceRoleSupabase set; userId is taken from the job.
 */
export async function processClaimedOutboxJob(
  serviceCtx: AuthContext,
  job: ClaimedOutboxJob,
): Promise<void> {
  const { id: outboxId, claim_token: claimToken, event_id, user_id, attempts } = job;

  if (!claimToken) return; // No ownership token — skip silently.

  const client = serviceCtx.serviceRoleSupabase;

  const event = await getSmartSaveEvent(client, event_id);
  if (!event) {
    await markOutboxDeadLetter(client, outboxId, claimToken, "event_not_found");
    return;
  }

  const { currency, metadata } = event;
  const transactionId = metadata["transactionId"] as string | undefined;
  const accountId     = metadata["accountId"]     as string | undefined;
  const amountMinor   = metadata["amountMinor"]   as number | undefined;

  if (!transactionId || !accountId || amountMinor == null) {
    await markOutboxDeadLetter(client, outboxId, claimToken, "invalid_event_metadata");
    return;
  }

  const userCtx: AuthContext = {
    userId:               user_id,
    email:                "",
    supabase:             client,
    serviceRoleSupabase:  client,
  };

  try {
    const result = await _captureTransaction(userCtx, transactionId, accountId, amountMinor, currency);
    if (result === null) {
      // Transaction permanently ineligible (config disabled, excluded, account gone).
      await markOutboxDeadLetter(client, outboxId, claimToken, "transaction_ineligible");
    } else {
      await markOutboxDone(client, outboxId, claimToken);
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    // P0013/P0015 = account not selected; P0014 = capture disabled; P0016 = recapture disabled.
    // These are permanent data-state errors — retrying cannot fix them.
    const code = (err as { code?: string }).code ?? "";
    if (code === "P0013" || code === "P0014" || code === "P0015" || code === "P0016") {
      await markOutboxDeadLetter(client, outboxId, claimToken, `permanent_ineligibility:${code}`);
    } else if (attempts >= MAX_OUTBOX_ATTEMPTS) {
      await markOutboxDeadLetter(client, outboxId, claimToken, msg);
    } else {
      await releaseOutboxClaim(client, outboxId, claimToken, msg);
    }
  }
}

/**
 * Release virtual Smart Save allocation — does NOT transfer money.
 * Reduces pool's total_released_minor by amountMinor.
 * Throws if amountMinor > confirmed balance (enforced by RPC).
 */
export async function releaseSmartSavings(
  ctx: AuthContext,
  currency: string,
  amountMinor: number,
  idempotencyKey: string,
): Promise<{ event_id: string; released_minor: number; idempotent: boolean }> {
  return callReleaseSmartSave(ctx.serviceRoleSupabase, ctx.userId, amountMinor, currency, idempotencyKey);
}
