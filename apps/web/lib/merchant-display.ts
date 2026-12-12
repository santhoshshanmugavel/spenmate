import { normalizeMerchantName, extractDomainHint } from "@spencare/domain-core";
import type { TransactionRow } from "@spencare/domain-application";
import { getMerchantsByIds, getMerchantsByNormalizedNames, getMerchantsByAliases, getMerchantAssetsByIds, officialMerchantAssetUrl, batchGetMerchantLogoSignedUrls, type TypedSupabaseClient } from "@spencare/domain-infra";

export type MerchantDisplay = { canonical_name: string; logo_url: string | null };

function cdnUrl(domain: string): string | null {
  const key = process.env.LOGO_DEV_PUBLISHABLE_KEY;
  if (!key) return null;
  return `https://img.logo.dev/${encodeURIComponent(domain)}?token=${key}&format=png&size=128&fallback=404`;
}

export async function displaysFromRows(
  serviceClient: TypedSupabaseClient,
  merchants: Array<{ id: string; canonical_name: string; logo_asset_id: string | null; website_domain: string | null }>,
): Promise<Map<string, MerchantDisplay>> {
  const withLogo = merchants.filter(m => m.logo_asset_id);
  const assets = (await getMerchantAssetsByIds(serviceClient, withLogo.map(m => m.logo_asset_id!)))
    .filter(a => withLogo.some(m => m.id === a.merchant_id && m.logo_asset_id === a.id));
  const byAssetId = new Map(assets.map(a => [a.id, a]));
  const paths = [...new Set(assets.flatMap(a => a.storage_path ? [a.storage_path] : []))];
  const signedUrls = paths.length
    ? await batchGetMerchantLogoSignedUrls(serviceClient, paths).catch(() => new Map<string, string>())
    : new Map<string, string>();

  const out = new Map<string, MerchantDisplay>();
  for (const m of merchants) {
    const selected = m.logo_asset_id ? byAssetId.get(m.logo_asset_id) : undefined;
    const asset = selected?.merchant_id === m.id ? selected : undefined;
    const path = asset?.storage_path ?? null;
    const storageUrl = path ? (signedUrls.get(path) ?? null) : null;
    const url = storageUrl ?? officialMerchantAssetUrl(asset) ?? (m.website_domain ? cdnUrl(m.website_domain) : null);
    out.set(m.id, { canonical_name: m.canonical_name, logo_url: url });
  }
  return out;
}

/** Core: batch-fetches merchant display data for an explicit list of merchant IDs. */
export async function buildMerchantDisplayMap(
  supabase: TypedSupabaseClient,
  serviceClient: TypedSupabaseClient,
  userId: string,
  ids: string[],
): Promise<Record<string, MerchantDisplay>> {
  const unique = [...new Set(ids)];
  if (!unique.length) return {};
  const merchants = await getMerchantsByIds(supabase, userId, unique);
  return Object.fromEntries(await displaysFromRows(serviceClient, merchants));
}

/**
 * Looks up merchants by raw name strings (case-insensitive, normalized).
 * Returns a map keyed by raw name lowercased+trimmed for easy caller lookup.
 */
export async function buildMerchantDisplayMapByRawNames(
  supabase: TypedSupabaseClient,
  serviceClient: TypedSupabaseClient,
  userId: string,
  rawNames: string[],
): Promise<Record<string, MerchantDisplay>> {
  if (!rawNames.length) return {};

  // rawLower → normalized DB key
  const rawToNorm = new Map<string, string>();
  for (const name of rawNames) {
    const raw = name.toLowerCase().trim();
    const norm = normalizeMerchantName(name) ?? raw;
    if (norm) rawToNorm.set(raw, norm);
  }
  const normalizedNames = [...new Set(rawToNorm.values())];
  if (!normalizedNames.length) return {};

  const [named, aliased] = await Promise.all([
    getMerchantsByNormalizedNames(supabase, userId, normalizedNames),
    getMerchantsByAliases(supabase, userId, normalizedNames),
  ]);
  const merchants = [...new Map([...named, ...aliased].map(m => [m.id, m])).values()]
    .filter(m => m.user_id === userId ? m.verification_status === "user_confirmed" : m.user_id === null && m.verification_status === "curated");
  const displays = await displaysFromRows(serviceClient, merchants);

  // normalized_name → display
  const normToDisplay = new Map<string, MerchantDisplay>();
  const normToDomain = new Map<string, string | null>();
  for (const norm of normalizedNames) {
    const matches = merchants.filter(m => m.normalized_name === norm || m.aliases?.includes(norm));
    const privateMatches = matches.filter(m => m.user_id === userId);
    const preferred = privateMatches.length ? privateMatches : matches;
    if (preferred.length === 1) {
      const display = displays.get(preferred[0]!.id);
      if (display) {
        normToDisplay.set(norm, display);
        normToDomain.set(norm, preferred[0]!.website_domain);
      }
    }
  }

  // Output keyed by raw lower
  const result: Record<string, MerchantDisplay> = {};
  for (const [raw, norm] of rawToNorm) {
    const domain = extractDomainHint(raw);
    if (domain && normToDomain.get(norm) !== domain) continue;
    const d = normToDisplay.get(norm);
    if (d) result[raw] = d;
  }
  return result;
}

/**
 * Builds a transaction-ID keyed display map for a list of transactions.
 * Linked transactions (with merchant_identity_id) are looked up by ID.
 * Unlinked transactions fall back to exact normalized merchant name lookup.
 */
export async function buildMerchantById(
  supabase: TypedSupabaseClient,
  serviceClient: TypedSupabaseClient,
  userId: string,
  transactions: TransactionRow[],
): Promise<Record<string, MerchantDisplay>> {
  const linked = transactions.filter(t => t.merchant_identity_id);
  const unlinked = transactions.filter(t => !t.merchant_identity_id && t.merchant);

  const linkedIds = [...new Set(linked.map(t => t.merchant_identity_id!))];
  const unlinkedRawNames = [...new Set(unlinked.map(t => t.merchant!))];

  const empty: Record<string, MerchantDisplay> = {};
  const [byId, byName] = await Promise.all([
    linkedIds.length ? buildMerchantDisplayMap(supabase, serviceClient, userId, linkedIds) : Promise.resolve(empty),
    unlinkedRawNames.length ? buildMerchantDisplayMapByRawNames(supabase, serviceClient, userId, unlinkedRawNames) : Promise.resolve(empty),
  ]);

  const result: Record<string, MerchantDisplay> = {};
  for (const t of transactions) {
    if (t.merchant_identity_id) {
      const d = byId[t.merchant_identity_id];
      if (d) result[t.id] = d;
    } else if (t.merchant) {
      const d = byName[t.merchant.toLowerCase().trim()];
      if (d) result[t.id] = d;
    }
  }
  return result;
}
