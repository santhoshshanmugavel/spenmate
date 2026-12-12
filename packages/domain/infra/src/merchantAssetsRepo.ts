import type { TypedSupabaseClient } from "./supabaseClients.js";

export interface MerchantAssetRow {
  id: string;
  merchant_id: string;
  provider: string;
  provider_ref: string;    // domain key sent to provider
  storage_path: string | null;
  mime_type: string | null;
  fetched_at: string;
  expires_at: string | null;
}

export interface UpsertMerchantAssetInput {
  merchantId: string;
  provider?: string;
  providerRef: string;
  storagePath?: string | null;
  mimeType?: string | null;
  expiresAt?: string | null;
}

const ASSET_COLUMNS =
  "id, merchant_id, provider, provider_ref, storage_path, mime_type, fetched_at, expires_at";

export async function getAsset(
  client: TypedSupabaseClient,
  merchantId: string,
  assetId?: string,
): Promise<MerchantAssetRow | null> {
  const { data, error } = await (client as never as {
    from: (t: string) => { select: (c: string) => { eq: (k: string, v: string) => { eq: (k: string, v: string) => { maybeSingle: () => Promise<{ data: MerchantAssetRow | null; error: unknown }> } } } }
  }).from("merchant_assets")
    .select(ASSET_COLUMNS)
    .eq("merchant_id", merchantId)
    .eq(assetId ? "id" : "provider", assetId ?? "logo_dev")
    .maybeSingle();
  if (error) throw error;
  return data;
}

/** Reads the catalogue's selected assets, without guessing provider filenames. */
export async function getMerchantAssetsByIds(
  client: TypedSupabaseClient,
  ids: string[],
): Promise<MerchantAssetRow[]> {
  if (!ids.length) return [];
  const { data, error } = await (client as unknown as {
    from: (table: string) => {
      select: (columns: string) => {
        in: (column: string, values: string[]) => Promise<{ data: MerchantAssetRow[] | null; error: unknown }>;
      };
    };
  }).from("merchant_assets").select(ASSET_COLUMNS).in("id", ids);
  if (error) throw error;
  return data ?? [];
}

/** Only explicitly approved catalogue assets may bypass the domain logo provider. */
export function officialMerchantAssetUrl(asset: MerchantAssetRow | undefined): string | null {
  if (asset?.provider !== "official") return null;
  try {
    const url = new URL(asset.provider_ref);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export async function upsertAsset(
  client: TypedSupabaseClient,
  input: UpsertMerchantAssetInput,
): Promise<MerchantAssetRow> {
  const { data, error } = await (client as never as {
    from: (t: string) => {
      upsert: (r: object, o: object) => {
        select: (c: string) => { single: () => Promise<{ data: MerchantAssetRow | null; error: unknown }> }
      }
    }
  }).from("merchant_assets").upsert(
    {
      merchant_id: input.merchantId,
      provider: input.provider ?? "logo_dev",
      provider_ref: input.providerRef,
      storage_path: input.storagePath ?? null,
      mime_type: input.mimeType ?? null,
      expires_at: input.expiresAt ?? null,
      fetched_at: new Date().toISOString(),
    },
    { onConflict: "merchant_id,provider" },
  ).select(ASSET_COLUMNS).single();
  if (error) throw error;
  return data!;
}

/** Removes expired assets so the logo pipeline can re-fetch on next access. */
export async function pruneExpiredAssets(client: TypedSupabaseClient): Promise<void> {
  const { error } = await (client as never as {
    from: (t: string) => { delete: () => { lt: (k: string, v: string) => Promise<{ error: unknown }> } }
  }).from("merchant_assets")
    .delete()
    .lt("expires_at", new Date().toISOString());
  if (error) throw error;
}

/**
 * Returns a 1-hour signed URL from the merchant-logos Supabase Storage bucket,
 * or null when storage_path is not set (asset not yet fetched).
 */
export async function getMerchantLogoSignedUrl(
  client: TypedSupabaseClient,
  storagePath: string,
  expiresInSeconds = 3600,
): Promise<string> {
  const { data, error } = await client.storage
    .from("merchant-logos")
    .createSignedUrl(storagePath, expiresInSeconds);
  if (error) throw error;
  return data.signedUrl;
}

/** Batch-signs multiple storage paths in a single API call. Returns a map of path → signedUrl. */
export async function batchGetMerchantLogoSignedUrls(
  client: TypedSupabaseClient,
  paths: string[],
  expiresInSeconds = 3600,
): Promise<Map<string, string>> {
  if (!paths.length) return new Map();
  const { data, error } = await client.storage
    .from("merchant-logos")
    .createSignedUrls(paths, expiresInSeconds);
  if (error) throw error;
  const result = new Map<string, string>();
  for (const item of (data ?? [])) {
    if (item.signedUrl && item.path) result.set(item.path, item.signedUrl);
  }
  return result;
}

/** Uploads a logo PNG to the merchant-logos bucket. Returns the storage path. */
export async function uploadMerchantLogo(
  client: TypedSupabaseClient,
  merchantId: string,
  provider: string,
  fileBytes: Uint8Array,
  contentType: string,
): Promise<string> {
  const path = `${merchantId}/${provider}.png`;
  const { error } = await client.storage
    .from("merchant-logos")
    .upload(path, fileBytes, { contentType, upsert: true });
  if (error) throw error;
  return path;
}
