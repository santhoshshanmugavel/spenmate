import {
  listSmartSaveConfigs,
  getSmartSavePool,
  listSmartSaveAllocations,
  listSmartSaveActivity as listSmartSaveActivityRepo,
  type SmartSaveConfigRow,
  type SmartSavePoolRow,
  type SmartSaveAllocationListRow,
  type SmartSaveAllocationStatus,
  type SmartSaveActivityRow,
} from "@spencare/domain-infra";
import type { AuthContext } from "../types.js";

export type { SmartSaveActivityRow };

export interface SmartSaveActivityFilter {
  currency?: string;
  status?: SmartSaveAllocationStatus | "all";
  capturedBefore?: string;
  limit?: number;
}

export interface SmartSaveCurrencyView {
  currency: string;
  isEnabled: boolean;
  exclusionThresholdMinor: number;
  confirmedMinor: number;
  pendingCcMinor: number;
  releasableMinor: number;
  totalCapturedMinor: number;
  totalReleasedMinor: number;
  totalReversedMinor: number;
}

export interface SmartSaveOverview {
  currencies: SmartSaveCurrencyView[];
  recentActivity: SmartSaveAllocationListRow[];
  isActivated: boolean;
}

/**
 * Fetches the full Smart Save overview for the UI: all configured currencies
 * with pool accounting, plus recent allocation activity.
 *
 * Returns `isActivated: false` when no config exists yet.
 */
export async function getSmartSaveOverview(
  ctx: AuthContext,
): Promise<SmartSaveOverview> {
  const configs: SmartSaveConfigRow[] = await listSmartSaveConfigs(ctx.supabase, ctx.userId);

  if (configs.length === 0) {
    return { currencies: [], recentActivity: [], isActivated: false };
  }

  const [pools, recentActivity] = await Promise.all([
    Promise.all(
      configs.map((c) => getSmartSavePool(ctx.supabase, ctx.userId, c.currency)),
    ),
    listSmartSaveAllocations(ctx.supabase, ctx.userId, undefined, 10),
  ]);

  const currencies: SmartSaveCurrencyView[] = configs.map((c, i) => {
    const pool: SmartSavePoolRow | null = pools[i] ?? null;
    const captured = pool?.total_captured_minor ?? 0;
    const released = pool?.total_released_minor ?? 0;
    const reversed = pool?.total_reversed_minor ?? 0;
    const confirmed = Math.max(0, captured - released - reversed);
    return {
      currency: c.currency,
      isEnabled: c.is_enabled,
      exclusionThresholdMinor: c.exclusion_threshold_minor,
      confirmedMinor: confirmed,
      pendingCcMinor: pool?.total_pending_cc_minor ?? 0,
      releasableMinor: confirmed,
      totalCapturedMinor: captured,
      totalReleasedMinor: released,
      totalReversedMinor: reversed,
    };
  });

  return { currencies, recentActivity, isActivated: true };
}

export async function getSmartSaveActivity(
  ctx: AuthContext,
  filter: SmartSaveActivityFilter = {},
): Promise<{ items: SmartSaveActivityRow[]; nextCursor: string | null }> {
  return listSmartSaveActivityRepo(ctx.supabase, ctx.userId, filter);
}
