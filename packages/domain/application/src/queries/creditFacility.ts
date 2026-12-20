/**
 * Single source of truth for shared-credit-facility limit arithmetic.
 *
 * A physical card in a shared relationship has its account-level limit cleared
 * (the relationship owns it). Therefore any screen that wants a correct
 * utilization figure must count each relationship's limit exactly once and
 * never add member-card limits. These pure helpers are reused by the dashboard,
 * the home page and any other consumer instead of re-deriving the formula.
 */
export interface LimitBearingAccount {
  type: string;
  is_archived?: boolean;
  credit_relationship_id?: string | null;
  credit_limit_minor?: number | null;
}

export interface CreditLimitSummary {
  /** Sum of active standalone card limits. */
  standaloneLimitMinor: number;
  /** Sum of relationship limits, each counted exactly once. */
  sharedLimitMinor: number;
  /** standaloneLimitMinor + sharedLimitMinor. */
  totalLimitMinor: number;
}

export function summarizeCreditLimits(
  accounts: LimitBearingAccount[],
  relationshipLimitById: Record<string, number>,
): CreditLimitSummary {
  const seenRelationships = new Set<string>();
  let standaloneLimitMinor = 0;
  let sharedLimitMinor = 0;

  for (const account of accounts) {
    if (account.type !== "credit_card" || account.is_archived) continue;
    const relationshipId = account.credit_relationship_id ?? null;
    if (relationshipId) {
      if (seenRelationships.has(relationshipId)) continue;
      seenRelationships.add(relationshipId);
      sharedLimitMinor += Math.max(0, relationshipLimitById[relationshipId] ?? 0);
    } else {
      standaloneLimitMinor += Math.max(0, account.credit_limit_minor ?? 0);
    }
  }

  return {
    standaloneLimitMinor,
    sharedLimitMinor,
    totalLimitMinor: standaloneLimitMinor + sharedLimitMinor,
  };
}

/** Integer-safe utilization percentage, clamped to [0, 100]. */
export function utilizationPercent(outstandingMinor: number, limitMinor: number): number {
  if (!Number.isFinite(limitMinor) || limitMinor <= 0) return 0;
  const pct = (outstandingMinor / limitMinor) * 100;
  return Math.min(100, Math.max(0, Math.round(pct)));
}
