import { normalizeMerchantName } from "@spencare/domain-core";
import type { TransactionRow } from "@spencare/domain-application";
import { getMerchantsByIds, getMerchantsByNormalizedNames, batchGetMerchantLogoSignedUrls, type TypedSupabaseClient } from "@spencare/domain-infra";

export type MerchantDisplay = { canonical_name: string; logo_url: string | null };

function cdnUrl(domain: string): string | null {
  const key = process.env.LOGO_DEV_PUBLISHABLE_KEY;
  if (!key) return null;
  return `https://img.logo.dev/${encodeURIComponent(domain)}?token=${key}&format=png&size=128&fallback=404`;
}

async function displaysFromRows(
  serviceClient: TypedSupabaseClient,
  merchants: Array<{ id: string; canonical_name: string; logo_asset_id: string | null; website_domain: string | null }>,
): Promise<Map<string, MerchantDisplay>> {
  const withLogo = merchants.filter(m => m.logo_asset_id);
  const paths = withLogo.map(m => `${m.id}/logo_dev.png`);
  const signedUrls = paths.length
    ? await batchGetMerchantLogoSignedUrls(serviceClient, paths).catch(() => new Map<string, string>())
    : new Map<string, string>();

  const out = new Map<string, MerchantDisplay>();
  for (const m of merchants) {
    const path = m.logo_asset_id ? `${m.id}/logo_dev.png` : null;
    const storageUrl = path ? (signedUrls.get(path) ?? null) : null;
    const url = storageUrl ?? (m.website_domain ? cdnUrl(m.website_domain) : null);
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

  const merchants = await getMerchantsByNormalizedNames(supabase, userId, normalizedNames);
  const displays = await displaysFromRows(serviceClient, merchants);

  // normalized_name → display
  const normToDisplay = new Map<string, MerchantDisplay>();
  for (const [id, display] of displays) {
    const m = merchants.find(r => r.id === id);
    if (m) normToDisplay.set(m.normalized_name, display);
  }

  // Output keyed by raw lower
  const result: Record<string, MerchantDisplay> = {};
  for (const [raw, norm] of rawToNorm) {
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
