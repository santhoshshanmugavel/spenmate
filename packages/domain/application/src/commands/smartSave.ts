import { Money, calculateSmartSaveContribution, type SmartSaveConfig, type SmartSaveTier } from "@spencare/domain-core";
import {
  findSmartSaveAllocationByTransaction,
  getSmartSaveConfig,
  checkSmartSaveExclusion,
  callCaptureSmartSave,
  getPendingCaptureRetries,
  getAccount,
  type SmartSaveAllocationRow,
  type SmartSaveConfigRow,
  type SmartSaveTierJson,
} from "@spencare/domain-infra";
import type { AuthContext } from "../types.js";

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
  if (!account || (account.type !== "bank" && account.type !== "cash")) return null;

  const isExcluded = await checkSmartSaveExclusion(ctx.supabase, ctx.userId, transactionId);
  if (isExcluded) return null;

  const existing = await findSmartSaveAllocationByTransaction(ctx.supabase, ctx.userId, transactionId);
  if (existing) return existing;

  const config = parseSmartSaveConfig(configRow);
  const amount = Money.fromMinorUnits(BigInt(amountMinor), currency);
  const contribution = calculateSmartSaveContribution(amount, config);
  if (!contribution) return null;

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
