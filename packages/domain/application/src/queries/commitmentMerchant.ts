import { normalizeMerchantName, extractDomainHint } from "@spencare/domain-core";
import { getMerchant, getMerchantsByNormalizedNames, getMerchantsByAliases } from "@spencare/domain-infra";
import type { AuthContext } from "../types.js";

/** Explicit selections win; automatic matching is exact, confirmed and owner-scoped. */
export async function resolveCommitmentMerchant(
  ctx: AuthContext,
  name: string,
  explicitId?: string | null,
): Promise<string | null> {
  if (explicitId !== undefined) {
    if (explicitId === null) return null;
    const merchant = await getMerchant(ctx.supabase, ctx.userId, explicitId);
    if (!merchant || (merchant.user_id !== null && merchant.user_id !== ctx.userId)) {
      throw new Error("Merchant not found.");
    }
    return merchant.id;
  }
  // A subscription label may append the customer's login email, not a merchant domain.
  const matchingName = name.replace(/\s*[-–]\s*\S+@\S+\s*$/u, "").trim();
  const normalized = normalizeMerchantName(matchingName);
  if (!normalized) return null;
  const [named, aliased] = await Promise.all([
    getMerchantsByNormalizedNames(ctx.supabase, ctx.userId, [normalized]),
    getMerchantsByAliases(ctx.supabase, ctx.userId, [normalized]),
  ]);
  const domain = extractDomainHint(matchingName);
  const candidates = [...new Map([...named, ...aliased].map(m => [m.id, m])).values()]
    .filter(m => m.normalized_name === normalized || m.aliases.includes(normalized))
    .filter(m => (m.user_id === ctx.userId && m.verification_status === "user_confirmed")
      || (m.user_id === null && m.verification_status === "curated"))
    .filter(m => !domain || m.website_domain === domain || m.aliases.includes(matchingName.toLowerCase().trim()));
  const privateMatches = candidates.filter(m => m.user_id === ctx.userId);
  const preferred = privateMatches.length ? privateMatches : candidates;
  return preferred.length === 1 ? preferred[0]!.id : null;
}
