import type { TransactionRow } from "@spencare/domain-application";
import { getMerchantsByIds, batchGetMerchantLogoSignedUrls, type TypedSupabaseClient } from "@spencare/domain-infra";

export type MerchantDisplay = { canonical_name: string; logo_url: string | null };

/**
 * Core: batch-fetches merchant display data for an explicit list of merchant IDs.
 */
export async function buildMerchantDisplayMap(
  supabase: TypedSupabaseClient,
  serviceClient: TypedSupabaseClient,
  userId: string,
  ids: string[],
): Promise<Record<string, MerchantDisplay>> {
  const unique = [...new Set(ids)];
  if (!unique.length) return {};

  const merchants = await getMerchantsByIds(supabase, userId, unique);
  const withLogo = merchants.filter(m => m.logo_asset_id);
  const paths = withLogo.map(m => `${m.id}/logo_dev.png`);

  let signedUrls = new Map<string, string>();
  if (paths.length) {
    signedUrls = await batchGetMerchantLogoSignedUrls(serviceClient, paths).catch(() => new Map());
  }

  const cdnKey = process.env.LOGO_DEV_API_KEY;
  const result: Record<string, MerchantDisplay> = {};
  for (const m of merchants) {
    const path = m.logo_asset_id ? `${m.id}/logo_dev.png` : null;
    const storageUrl = path ? (signedUrls.get(path) ?? null) : null;
    const cdnUrl =
      !storageUrl && m.website_domain && cdnKey
        ? `https://img.logo.dev/${encodeURIComponent(m.website_domain)}?token=${cdnKey}&format=png&size=128&fallback=404`
        : null;
    result[m.id] = {
      canonical_name: m.canonical_name,
      logo_url: storageUrl ?? cdnUrl,
    };
  }
  return result;
}

/**
 * Batch-fetches merchant display data (name + signed logo URL) for a set of
 * transactions. One DB query + one Storage batch call — no N+1 regardless of
 * how many linked merchants are on the page.
 */
export async function buildMerchantById(
  supabase: TypedSupabaseClient,
  serviceClient: TypedSupabaseClient,
  userId: string,
  transactions: TransactionRow[],
): Promise<Record<string, MerchantDisplay>> {
  const ids = transactions.flatMap(t => t.merchant_identity_id ? [t.merchant_identity_id] : []);
  return buildMerchantDisplayMap(supabase, serviceClient, userId, ids);
}
