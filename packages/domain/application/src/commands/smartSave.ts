import { Money, calculateSmartSaveContribution, type SmartSaveConfig, type SmartSaveTier } from "@spencare/domain-core";
import {
  findSmartSaveAllocationByTransaction,
  getSmartSaveConfig,
  checkSmartSaveExclusion,
  callCaptureSmartSave,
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
 * First vertical slice: eligible bank/cash expense → Smart Save virtual allocation.
 *
 * Returns the allocation row on success, null when the transaction is ineligible
 * (wrong account type, exclusion, below threshold, Smart Save disabled/unconfigured).
 * This function never throws for ineligibility — only propagates unexpected DB errors.
 *
 * Idempotent: a second call for the same transactionId returns the existing allocation.
 *
 * MUST NOT debit any account balance, create an income/expense/transfer, or process
 * pre-activation transactions (config must exist and be enabled). The DB-level
 * `capture_smart_save` RPC enforces the type=expense constraint server-side.
 */
export async function captureExpenseSmartSave(
  ctx: AuthContext,
  transactionId: string,
  accountId: string,
  amountMinor: number,
  currency: string,
): Promise<SmartSaveAllocationRow | null> {
  // 1. Load config — exits if Smart Save is not configured or disabled.
  const configRow = await getSmartSaveConfig(ctx.supabase, ctx.userId, currency);
  if (!configRow || !configRow.is_enabled) return null;

  // 2. Load account — only bank and cash accounts are eligible for Smart Save.
  const account = await getAccount(ctx.supabase, ctx.userId, accountId);
  if (!account || (account.type !== "bank" && account.type !== "cash")) return null;

  // 3. Check exclusion — user may have excluded this transaction.
  const isExcluded = await checkSmartSaveExclusion(ctx.supabase, ctx.userId, transactionId);
  if (isExcluded) return null;

  // 4. Idempotency — if already captured, return the existing allocation.
  const existing = await findSmartSaveAllocationByTransaction(ctx.supabase, ctx.userId, transactionId);
  if (existing) return existing;

  // 5. Calculate contribution using the pure domain engine.
  const config = parseSmartSaveConfig(configRow);
  const amount = Money.fromMinorUnits(BigInt(amountMinor), currency);
  const contribution = calculateSmartSaveContribution(amount, config);
  if (!contribution) return null; // below exclusion threshold or no matching tier

  // 6. Capture via the SECURITY DEFINER RPC.
  await callCaptureSmartSave(ctx.supabase, ctx.userId, {
    transactionId,
    contributionMinor: Number(contribution.amountMinorUnits),
    configSnapshot: serializeConfigSnapshot(config),
    currency,
    accountId,
    idempotencyKey: `capture:${transactionId}`,
  });

  // 7. Return the freshly written allocation row.
  return findSmartSaveAllocationByTransaction(ctx.supabase, ctx.userId, transactionId);
}
