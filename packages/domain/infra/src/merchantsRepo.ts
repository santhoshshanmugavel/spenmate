import type { TypedSupabaseClient } from "./supabaseClients.js";

export type MerchantEntityType = "business" | "person" | "government" | "utility";
export type MerchantVerificationStatus = "unverified" | "user_confirmed" | "curated";
export type MerchantIdentitySource =
  | "inferred" | "user_manual" | "import" | "receipt" | "gmail" | "backfill" | "seed";

export interface MerchantRow {
  id: string;
  user_id: string | null;        // null = shared/curated
  canonical_name: string;
  normalized_name: string;
  entity_type: MerchantEntityType;
  aliases: string[];
  website_domain: string | null;
  verification_status: MerchantVerificationStatus;
  identity_source: MerchantIdentitySource;
  logo_asset_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateMerchantInput {
  userId: string | null;         // null = shared/curated (service role only)
  canonicalName: string;
  normalizedName: string;
  entityType?: MerchantEntityType;
  aliases?: string[];
  websiteDomain?: string | null;
  verificationStatus?: MerchantVerificationStatus;
  identitySource?: MerchantIdentitySource;
}

export interface UpdateMerchantPatch {
  canonicalName?: string;
  normalizedName?: string;
  entityType?: MerchantEntityType;
  aliases?: string[];
  websiteDomain?: string | null;
  verificationStatus?: MerchantVerificationStatus;
  identitySource?: MerchantIdentitySource;
  logoAssetId?: string | null;
}

const MERCHANT_COLUMNS =
  "id, user_id, canonical_name, normalized_name, entity_type, aliases, website_domain, verification_status, identity_source, logo_asset_id, created_at, updated_at";

/** Same exact, verified matcher used by the transaction write trigger. */
export async function findVerifiedMerchant(
  client: TypedSupabaseClient,
  userId: string,
  rawName: string,
): Promise<MerchantRow | null> {
  // Kept here until generated database types are regenerated after deployment.
  const { data, error } = await (client as unknown as {
    rpc: (name: string, args: object) => Promise<{ data: string | null; error: unknown }>;
  }).rpc("resolve_merchant_identity", { p_user_id: userId, p_raw_name: rawName });
  if (error) throw error;
  return data ? getMerchant(client, userId, data) : null;
}

export async function createMerchant(
  client: TypedSupabaseClient,
  input: CreateMerchantInput,
): Promise<MerchantRow> {
  const { data, error } = await (client as never as {
    from: (t: string) => { insert: (r: object) => { select: (c: string) => { single: () => Promise<{ data: MerchantRow | null; error: unknown }> } } }
  }).from("merchants").insert({
    user_id: input.userId,
    canonical_name: input.canonicalName,
    normalized_name: input.normalizedName,
    entity_type: input.entityType ?? "business",
    aliases: input.aliases ?? [],
    website_domain: input.websiteDomain ?? null,
    verification_status: input.verificationStatus ?? "unverified",
    identity_source: input.identitySource ?? "inferred",
  }).select(MERCHANT_COLUMNS).single();
  if (error) throw error;
  return data!;
}

export async function getMerchant(
  client: TypedSupabaseClient,
  userId: string,
  id: string,
): Promise<MerchantRow | null> {
  const { data, error } = await (client as never as {
    from: (t: string) => { select: (c: string) => { eq: (k: string, v: string) => { or: (f: string) => { maybeSingle: () => Promise<{ data: MerchantRow | null; error: unknown }> } } } }
  }).from("merchants")
    .select(MERCHANT_COLUMNS)
    .eq("id", id)
    .or(`user_id.is.null,user_id.eq.${userId}`)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/** Fetches multiple merchants by IDs in a single query, scoped to userId (private or shared). */
export async function getMerchantsByIds(
  client: TypedSupabaseClient,
  userId: string,
  ids: string[],
): Promise<MerchantRow[]> {
  if (!ids.length) return [];
  const { data, error } = await (client as never as {
    from: (t: string) => { select: (c: string) => { in: (k: string, v: string[]) => { or: (f: string) => Promise<{ data: MerchantRow[] | null; error: unknown }> } } }
  }).from("merchants")
    .select(MERCHANT_COLUMNS)
    .in("id", ids)
    .or(`user_id.is.null,user_id.eq.${userId}`);
  if (error) throw error;
  return data ?? [];
}

/** Fetches merchants whose normalized_name is in `names`, scoped to userId (private or shared). */
export async function getMerchantsByNormalizedNames(
  client: TypedSupabaseClient,
  userId: string,
  names: string[],
): Promise<MerchantRow[]> {
  if (!names.length) return [];
  const { data, error } = await (client as never as {
    from: (t: string) => { select: (c: string) => { in: (k: string, v: string[]) => { or: (f: string) => Promise<{ data: MerchantRow[] | null; error: unknown }> } } }
  }).from("merchants")
    .select(MERCHANT_COLUMNS)
    .in("normalized_name", names)
    .or(`user_id.is.null,user_id.eq.${userId}`);
  if (error) throw error;
  return data ?? [];
}

export async function updateMerchant(
  client: TypedSupabaseClient,
  userId: string,
  id: string,
  patch: UpdateMerchantPatch,
): Promise<MerchantRow> {
  const updates: Record<string, unknown> = {};
  if (patch.canonicalName !== undefined) updates.canonical_name = patch.canonicalName;
  if (patch.normalizedName !== undefined) updates.normalized_name = patch.normalizedName;
  if (patch.entityType !== undefined) updates.entity_type = patch.entityType;
  if (patch.aliases !== undefined) updates.aliases = patch.aliases;
  if (patch.websiteDomain !== undefined) updates.website_domain = patch.websiteDomain;
  if (patch.verificationStatus !== undefined) updates.verification_status = patch.verificationStatus;
  if (patch.identitySource !== undefined) updates.identity_source = patch.identitySource;
  if (patch.logoAssetId !== undefined) updates.logo_asset_id = patch.logoAssetId;

  const { data, error } = await (client as never as {
    from: (t: string) => { update: (r: object) => { eq: (k: string, v: string) => { eq: (k: string, v: string) => { select: (c: string) => { single: () => Promise<{ data: MerchantRow | null; error: unknown }> } } } } }
  }).from("merchants")
    .update(updates)
    .eq("id", id)
    .eq("user_id", userId)       // only own private merchants; shared tier uses service role
    .select(MERCHANT_COLUMNS)
    .single();
  if (error) throw error;
  return data!;
}

/**
 * Searches merchants by normalized_name prefix and GIN aliases membership.
 * Returns shared merchants (user_id IS NULL) UNION user's private merchants.
 * This is the indexed hot-path for autocomplete — must respond under 100ms.
 *
 * Uses ilike on normalized_name for prefix match and GIN @> for alias match;
 * Supabase PostgREST doesn't expose a combined index-aware OR easily, so we
 * do two targeted queries and merge client-side (both are index hits, so each
 * is well under 50ms at scale).
 */
export async function searchMerchantsIndexed(
  client: TypedSupabaseClient,
  userId: string,
  query: string,
  limit = 10,
): Promise<MerchantRow[]> {
  if (!query || !query.trim()) return [];
  const q = query.toLowerCase().trim();

  // Query 1: normalized_name prefix match (uses merchants_normalized_name_idx)
  const nameResult = await (client as never as {
    from: (t: string) => { select: (c: string) => { ilike: (k: string, v: string) => { or: (f: string) => { limit: (n: number) => { order: (k: string) => Promise<{ data: MerchantRow[] | null; error: unknown }> } } } } }
  }).from("merchants")
    .select(MERCHANT_COLUMNS)
    .ilike("normalized_name", `${q}%`)
    .or(`user_id.is.null,user_id.eq.${userId}`)
    .limit(limit)
    .order("canonical_name");

  if (nameResult.error) throw nameResult.error;
  const nameRows = nameResult.data ?? [];

  // Query 2: GIN aliases array contains query term (uses merchants_aliases_gin_idx)
  const aliasResult = await (client as never as {
    from: (t: string) => { select: (c: string) => { contains: (k: string, v: string[]) => { or: (f: string) => { limit: (n: number) => Promise<{ data: MerchantRow[] | null; error: unknown }> } } } }
  }).from("merchants")
    .select(MERCHANT_COLUMNS)
    .contains("aliases", [q])
    .or(`user_id.is.null,user_id.eq.${userId}`)
    .limit(limit);

  if (aliasResult.error) throw aliasResult.error;
  const aliasRows = aliasResult.data ?? [];

  // Merge, deduplicate by id, preserve name-match order first
  const seen = new Set<string>();
  const merged: MerchantRow[] = [];
  for (const row of [...nameRows, ...aliasRows]) {
    if (!seen.has(row.id)) {
      seen.add(row.id);
      merged.push(row);
    }
  }
  return merged.slice(0, limit);
}

/**
 * Finds an existing merchant by normalized_name scoped to userId (or shared),
 * or creates a new private merchant if none exists. Used to deduplicate
 * merchants created from manual entry and autocomplete "Create new" flow.
 */
export async function upsertMerchantByNormalizedName(
  client: TypedSupabaseClient,
  userId: string,
  input: CreateMerchantInput,
): Promise<MerchantRow> {
  // Check exact normalized_name match first (private or shared)
  const { data: existing, error: lookupError } = await (client as never as {
    from: (t: string) => { select: (c: string) => { eq: (k: string, v: string) => { or: (f: string) => { maybeSingle: () => Promise<{ data: MerchantRow | null; error: unknown }> } } } }
  }).from("merchants")
    .select(MERCHANT_COLUMNS)
    .eq("normalized_name", input.normalizedName)
    .or(`user_id.is.null,user_id.eq.${userId}`)
    .maybeSingle();

  if (lookupError) throw lookupError;
  if (existing) return existing;

  return createMerchant(client, { ...input, userId });
}

/**
 * Finds a user-confirmed private merchant by exact normalized name.
 * Used by Tier 2 of the resolver: "user-confirmed identity on a prior
 * transaction from the same account with identical normalized_name."
 * Returns null when no confirmed record exists for this user.
 */
export async function findConfirmedMerchantByNormalizedName(
  client: TypedSupabaseClient,
  userId: string,
  normalizedName: string,
): Promise<MerchantRow | null> {
  const { data, error } = await (client as never as {
    from: (t: string) => { select: (c: string) => { eq: (k: string, v: string) => { eq: (k: string, v: string) => { eq: (k: string, v: string) => { maybeSingle: () => Promise<{ data: MerchantRow | null; error: unknown }> } } } } }
  }).from("merchants")
    .select(MERCHANT_COLUMNS)
    .eq("user_id", userId)
    .eq("normalized_name", normalizedName)
    .eq("verification_status", "user_confirmed")
    .maybeSingle();
  if (error) throw error;
  return data;
}

/**
 * Finds a merchant by website_domain: private (user-scoped) first, shared fallback.
 * Two-query approach avoids maybeSingle() throwing PGRST116 when both a shared and
 * a private merchant share the same domain (possible once the shared registry is seeded).
 * Used by Tier 7 of the resolver: domain/keyword inference from text.
 */
export async function findMerchantByDomain(
  client: TypedSupabaseClient,
  userId: string,
  domain: string,
): Promise<MerchantRow | null> {
  // Prefer user's private merchant
  const { data: privateData, error: privateError } = await (client as never as {
    from: (t: string) => { select: (c: string) => { eq: (k: string, v: string) => { eq: (k: string, v: string) => { maybeSingle: () => Promise<{ data: MerchantRow | null; error: unknown }> } } } }
  }).from("merchants")
    .select(MERCHANT_COLUMNS)
    .eq("user_id", userId)
    .eq("website_domain", domain)
    .maybeSingle();
  if (privateError) throw privateError;
  if (privateData) return privateData;

  // Fall back to shared/curated tier (user_id IS NULL)
  const { data: sharedData, error: sharedError } = await (client as never as {
    from: (t: string) => { select: (c: string) => { is: (k: string, v: null) => { eq: (k: string, v: string) => { maybeSingle: () => Promise<{ data: MerchantRow | null; error: unknown }> } } } }
  }).from("merchants")
    .select(MERCHANT_COLUMNS)
    .is("user_id", null)
    .eq("website_domain", domain)
    .maybeSingle();
  if (sharedError) throw sharedError;
  return sharedData;
}

/**
 * Sets logo_asset_id on a merchant row using service-role (works for shared
 * merchants with user_id IS NULL). Conditional: only writes if logo_asset_id
 * is currently NULL — safe for concurrent requests and never overwrites a
 * verified/curated logo.
 */
export async function updateMerchantLogoAsset(
  serviceClient: TypedSupabaseClient,
  merchantId: string,
  assetId: string,
): Promise<void> {
  const { error } = await (serviceClient as never as {
    from: (t: string) => {
      update: (r: object) => {
        eq: (k: string, v: string) => {
          is: (k: string, v: null) => Promise<{ error: unknown }>
        }
      }
    }
  }).from("merchants")
    .update({ logo_asset_id: assetId })
    .eq("id", merchantId)
    .is("logo_asset_id", null);
  if (error) throw error;
}

/**
 * Appends a normalized alias to a user-owned merchant's aliases array.
 * No-ops if the merchant is shared (user_id IS NULL), if the alias is already
 * present, or if the alias is empty. Idempotent.
 */
export async function appendMerchantAlias(
  client: TypedSupabaseClient,
  userId: string,
  merchantId: string,
  normalizedAlias: string,
): Promise<void> {
  if (!normalizedAlias) return;
  const { data, error: readErr } = await (client as never as {
    from: (t: string) => {
      select: (c: string) => {
        eq: (k: string, v: string) => {
          eq: (k: string, v: string) => {
            maybeSingle: () => Promise<{ data: { id: string; aliases: string[] } | null; error: unknown }>
          }
        }
      }
    }
  }).from("merchants")
    .select("id, aliases")
    .eq("id", merchantId)
    .eq("user_id", userId)
    .maybeSingle();
  if (readErr) throw readErr;
  if (!data) return; // shared merchant — alias storage not supported on shared tier
  const current: string[] = data.aliases ?? [];
  if (current.includes(normalizedAlias)) return;
  const { error: writeErr } = await (client as never as {
    from: (t: string) => {
      update: (r: object) => {
        eq: (k: string, v: string) => {
          eq: (k: string, v: string) => Promise<{ error: unknown }>
        }
      }
    }
  }).from("merchants")
    .update({ aliases: [...current, normalizedAlias] })
    .eq("id", merchantId)
    .eq("user_id", userId);
  if (writeErr) throw writeErr;
}

/**
 * Finds a user-confirmed private merchant where aliases @> [normalizedAlias].
 * Used by the tier-2b path of the resolver to match future transactions whose
 * raw name normalizes to an alias stored during a past correction.
 */
export async function findConfirmedMerchantByAlias(
  client: TypedSupabaseClient,
  userId: string,
  normalizedAlias: string,
): Promise<MerchantRow | null> {
  if (!normalizedAlias) return null;
  const { data, error } = await (client as never as {
    from: (t: string) => {
      select: (c: string) => {
        eq: (k: string, v: string) => {
          eq: (k: string, v: string) => {
            contains: (k: string, v: string[]) => {
              maybeSingle: () => Promise<{ data: MerchantRow | null; error: unknown }>
            }
          }
        }
      }
    }
  }).from("merchants")
    .select(MERCHANT_COLUMNS)
    .eq("user_id", userId)
    .eq("verification_status", "user_confirmed")
    .contains("aliases", [normalizedAlias])
    .maybeSingle();
  if (error) throw error;
  return data;
}

/**
 * Sets merchant_identity_id on a transaction (user_confirmed association).
 * Called by confirmMerchant in the resolver.
 */
export async function linkTransactionMerchant(
  client: TypedSupabaseClient,
  userId: string,
  transactionId: string,
  merchantId: string,
): Promise<void> {
  const { error } = await (client as never as {
    from: (t: string) => { update: (r: object) => { eq: (k: string, v: string) => { eq: (k: string, v: string) => Promise<{ error: unknown }> } } }
  }).from("transactions")
    .update({ merchant_identity_id: merchantId })
    .eq("id", transactionId)
    .eq("user_id", userId);
  if (error) throw error;
}
