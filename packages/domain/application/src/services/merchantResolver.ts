/**
 * Merchant Identity resolver — Phase 2: full 7-tier resolution chain.
 * Coordinates the normalizer, DB repos, and logo pipeline.
 * All writes here are user-scoped; shared-tier mutations require service role
 * and are out of scope until Phase 5+.
 *
 * Tier chain (highest tier that returns a match wins):
 *   1  Existing user-confirmed merchant_identity_id on this transaction   → high
 *   2  User-confirmed match in private registry (same normalized name)    → high
 *   3  Bill/commitment merchant hint (caller pre-fetches id)              → medium
 *   4  Import/statement merchant hint (caller pre-fetches id)             → medium
 *   5  Receipt extraction with high confidence                            → medium
 *   6  Fuzzy normalized-name match (Levenshtein ≤ 2) in registry         → low
 *   7  Domain/keyword inference from description or notes                 → low
 */

import { normalizeMerchantName, extractDomainHint, levenshteinDistance } from "@spencare/domain-core";
import {
  searchMerchantsIndexed,
  upsertMerchantByNormalizedName,
  findConfirmedMerchantByNormalizedName,
  findConfirmedMerchantByAlias,
  getMerchantsByNormalizedNames,
  findVerifiedMerchant,
  appendMerchantAlias,
  findMerchantByDomain,
  getMerchant as dbGetMerchant,
  updateMerchant as dbUpdateMerchant,
  createMerchant as dbCreateMerchant,
  linkTransactionMerchant,
  getAsset,
  officialMerchantAssetUrl,
  upsertAsset,
  uploadMerchantLogo,
  getMerchantLogoSignedUrl,
  fetchLogoViaApi,
  updateMerchantLogoAsset,
  type MerchantRow,
  type CreateMerchantInput,
  type UpdateMerchantPatch,
  type TypedSupabaseClient,
} from "@spencare/domain-infra";

export interface ResolveMerchantInput {
  /** Raw merchant text as it appears in the transaction or description. */
  rawName: string;
  /** Tier 1: existing merchant_identity_id already on this transaction (if any). */
  existingMerchantId?: string | null;
  /** Tier 3: merchant_identity_id from a matching bill/commitment definition. */
  billMerchantId?: string | null;
  /** Tier 4: merchant_identity_id from a matching import/statement source. */
  importMerchantId?: string | null;
  /** Tier 5: canonical merchant name returned by receipt extraction. */
  receiptMerchantName?: string | null;
  /** Tier 5: confidence from receipt extraction (Claude Haiku). */
  receiptConfidence?: "high" | "medium" | "low" | null;
  /** Tier 7: raw description or notes field — used for domain hint extraction. */
  rawDescription?: string | null;
}

export interface MerchantResolution {
  merchant: MerchantRow;
  confidence: "high" | "medium" | "low";
  tier: 1 | 2 | 3 | 4 | 5 | 6 | 7;
}

/**
 * Resolves a raw merchant string to a canonical merchant record.
 * Walks the 7-tier chain and returns on the first match, highest tier first.
 * Returns null only when every tier misses (truly unresolvable).
 *
 * Does NOT overwrite a user-confirmed merchant_identity_id — the caller must
 * check tier 1 output before deciding whether to persist the resolution.
 */
export async function resolveMerchant(
  client: TypedSupabaseClient,
  userId: string,
  input: ResolveMerchantInput,
): Promise<MerchantResolution | null> {
  // ── Tier 1 ──────────────────────────────────────────────────────────────────
  // If this transaction already has a user-confirmed merchant, honour it and
  // stop immediately — do not silently overwrite.
  if (input.existingMerchantId) {
    const existing = await dbGetMerchant(client, userId, input.existingMerchantId);
    if (existing?.verification_status === "user_confirmed") {
      return { merchant: existing, confidence: "high", tier: 1 };
    }
  }

  // All remaining tiers require a normalizable name.
  const normalizedInput = normalizeMerchantName(input.rawName);
  if (!normalizedInput) return null;
  const inputDomain = extractDomainHint(input.rawName);
  const domainCompatible = (merchant: MerchantRow) => !inputDomain
    || merchant.website_domain === inputDomain
    || merchant.aliases.includes(input.rawName.toLowerCase().trim());

  // ── Tier 2 ──────────────────────────────────────────────────────────────────
  // User-confirmed private merchant with identical normalized name.
  // Implements "user-confirmed identity on a prior transaction from the same
  // account with identical normalized_name" — the user has already tagged and
  // confirmed this merchant name, so we reuse it without ambiguity.
  const confirmedPrivate = await findConfirmedMerchantByNormalizedName(
    client,
    userId,
    normalizedInput,
  );
  if (confirmedPrivate && domainCompatible(confirmedPrivate)) {
    return { merchant: confirmedPrivate, confidence: "high", tier: 2 };
  }

  // User-confirmed private merchant where normalizedInput matches a stored alias
  // (e.g. "swiggy order" → Swiggy after a past correction stored "swiggy order" as alias).
  const confirmedByAlias = await findConfirmedMerchantByAlias(client, userId, normalizedInput);
  if (confirmedByAlias && domainCompatible(confirmedByAlias)) {
    return { merchant: confirmedByAlias, confidence: "high", tier: 2 };
  }

  // Exact curated names AND verified aliases are high confidence too.
  // Reuse the database matcher so every creation path and backfill agree.
  const verified = await findVerifiedMerchant(client, userId, input.rawName);
  if (verified) {
    return { merchant: verified, confidence: "high", tier: 2 };
  }

  // ── Tier 3 ──────────────────────────────────────────────────────────────────
  // Bill/commitment merchant hint. The caller looks up the matching bill and
  // passes its merchant_identity_id here. We just fetch and verify it exists.
  if (input.billMerchantId) {
    const billMerchant = await dbGetMerchant(client, userId, input.billMerchantId);
    if (billMerchant) {
      return { merchant: billMerchant, confidence: "medium", tier: 3 };
    }
  }

  // ── Tier 4 ──────────────────────────────────────────────────────────────────
  // Import/statement merchant hint (same pattern as tier 3).
  if (input.importMerchantId) {
    const importMerchant = await dbGetMerchant(client, userId, input.importMerchantId);
    if (importMerchant) {
      return { merchant: importMerchant, confidence: "medium", tier: 4 };
    }
  }

  // ── Tier 5 ──────────────────────────────────────────────────────────────────
  // Receipt extraction with high confidence (Claude Haiku output).
  // Only "high" confidence is acted on here — medium/low fall through.
  if (input.receiptConfidence === "high" && input.receiptMerchantName) {
    const normalizedReceipt = normalizeMerchantName(input.receiptMerchantName);
    if (normalizedReceipt) {
      const hits = await getMerchantsByNormalizedNames(client, userId, [normalizedReceipt]);
      if (hits.length === 1 && hits[0]!.normalized_name === normalizedReceipt) {
        return { merchant: hits[0]!, confidence: "medium", tier: 5 };
      }
    }
  }

  // ── Tier 6 ──────────────────────────────────────────────────────────────────
  // Fuzzy match: Levenshtein distance ≤ 2 against existing registry entries.
  // Guard: skip for inputs shorter than 3 chars — the edit-distance threshold
  // becomes too broad relative to the string length and produces false positives
  // (e.g. "am" matches "ai", "id", "em" at distance 1).
  // Requires a UNIQUE closest candidate — if multiple candidates share the
  // minimum distance, return unresolved rather than pick arbitrarily.
  if (normalizedInput.length >= 3) {
    const candidates = await searchMerchantsIndexed(client, userId, normalizedInput, 10);
    let best: MerchantRow | null = null;
    let bestDist = 3; // one above threshold — anything ≤ 2 qualifies
    let ambiguous = false;
    for (const c of candidates) {
      const d = levenshteinDistance(c.normalized_name, normalizedInput, 2);
      if (d < bestDist) {
        best = c;
        bestDist = d;
        ambiguous = false;
      } else if (d === bestDist) {
        ambiguous = true;
      }
    }
    if (best && !ambiguous) {
      return { merchant: best, confidence: "low", tier: 6 };
    }
  }

  // ── Tier 7 ──────────────────────────────────────────────────────────────────
  // Domain/keyword inference: extract a domain hint from the description or
  // name, then find a merchant whose website_domain matches.
  const rawText = input.rawDescription ?? input.rawName;
  const domain = extractDomainHint(rawText);
  if (domain) {
    const domainMatch = await findMerchantByDomain(client, userId, domain);
    if (domainMatch) {
      return { merchant: domainMatch, confidence: "low", tier: 7 };
    }
  }

  return null;
}

/**
 * Resolves merchant identities for a batch of items sequentially.
 * Each item is identified by an opaque `id` (transaction id, candidate id, etc.)
 * Returns a Map from that id to the resolution result (null = unresolved).
 *
 * The caller is responsible for pagination, error handling, and idempotency —
 * Identical normalized inputs and hints reuse one lookup (invoice split lines).
 */
export async function resolveMerchantBatch(
  client: TypedSupabaseClient,
  userId: string,
  items: Array<{ id: string } & ResolveMerchantInput>,
): Promise<Map<string, MerchantResolution | null>> {
  const results = new Map<string, MerchantResolution | null>();
  const resolvedInputs = new Map<string, MerchantResolution | null>();
  const verifiedNames = new Map<string, MerchantResolution>();
  for (const { id, ...input } of items) {
    const nameKey = JSON.stringify([normalizeMerchantName(input.rawName), extractDomainHint(input.rawName)]);
    const verified = !input.existingMerchantId ? verifiedNames.get(nameKey) : undefined;
    if (verified) {
      results.set(id, verified);
      continue;
    }
    const key = JSON.stringify([
      nameKey, input.existingMerchantId,
      input.billMerchantId, input.importMerchantId, input.receiptMerchantName,
      input.receiptConfidence, input.rawDescription,
    ]);
    if (!resolvedInputs.has(key)) {
      resolvedInputs.set(key, await resolveMerchant(client, userId, input));
    }
    const resolution = resolvedInputs.get(key) ?? null;
    if (!input.existingMerchantId && resolution?.confidence === "high" && resolution.tier === 2) {
      verifiedNames.set(nameKey, resolution);
    }
    results.set(id, resolution);
  }
  return results;
}

/** Returns up to `limit` merchants matching `query` — shared + user private. */
export async function searchMerchants(
  client: TypedSupabaseClient,
  userId: string,
  query: string,
  limit = 10,
): Promise<MerchantRow[]> {
  return searchMerchantsIndexed(client, userId, query, limit);
}

export async function getMerchant(
  client: TypedSupabaseClient,
  userId: string,
  id: string,
): Promise<MerchantRow | null> {
  return dbGetMerchant(client, userId, id);
}

export async function createMerchant(
  client: TypedSupabaseClient,
  userId: string,
  input: Omit<CreateMerchantInput, "userId">,
): Promise<MerchantRow> {
  return upsertMerchantByNormalizedName(client, userId, { ...input, userId });
}

export async function updateMerchant(
  client: TypedSupabaseClient,
  userId: string,
  id: string,
  patch: UpdateMerchantPatch,
): Promise<MerchantRow> {
  return dbUpdateMerchant(client, userId, id, patch);
}

/**
 * Links a merchant to a transaction. For private merchants, also marks as
 * user_confirmed and stores the raw bank text as an alias for future auto-match.
 * Shared merchants (user_id IS NULL) are linked as-is — their curation status
 * is global and must not be overwritten by per-user confirmation.
 */
export async function confirmMerchantForTransaction(
  client: TypedSupabaseClient,
  userId: string,
  merchantId: string,
  transactionId: string,
  rawMerchantText?: string | null,
): Promise<MerchantRow> {
  const existing = await dbGetMerchant(client, userId, merchantId);
  if (!existing) throw new Error(`Merchant ${merchantId} not found`);

  let result = existing;
  if (existing.user_id === userId) {
    // Private merchant: mark confirmed and store alias
    result = await dbUpdateMerchant(client, userId, merchantId, {
      verificationStatus: "user_confirmed",
    });
    if (rawMerchantText) {
      const alias = normalizeMerchantName(rawMerchantText);
      if (alias && alias !== result.normalized_name) {
        await appendMerchantAlias(client, userId, merchantId, alias);
      }
    }
  }
  // Shared merchant (user_id IS NULL): skip status update, link only
  await linkTransactionMerchant(client, userId, transactionId, merchantId);
  return result;
}

/**
 * Returns a 1-hour signed URL for the merchant's logo, fetching and caching
 * it from Logo.dev if not already in Supabase Storage.
 *
 * Uses serviceClient for storage writes (upload requires service role).
 * Uses anonClient for reads and merchant_assets upsert.
 *
 * Returns null when:
 * - Merchant has no website_domain
 * - Logo.dev returns nothing (quota, 404, HTTP 402, etc.)
 * - LOGO_DEV_API_KEY is unset
 */
export async function getMerchantLogoUrl(
  anonClient: TypedSupabaseClient,
  serviceClient: TypedSupabaseClient,
  userId: string,
  merchantId: string,
): Promise<string | null> {
  const merchant = await dbGetMerchant(anonClient, userId, merchantId);
  if (!merchant) return null;
  const existing = await getAsset(anonClient, merchantId, merchant.logo_asset_id ?? undefined);
  if (existing?.storage_path) {
    return getMerchantLogoSignedUrl(serviceClient, existing.storage_path);
  }
  const officialUrl = officialMerchantAssetUrl(existing ?? undefined);
  if (officialUrl) return officialUrl;

  if (!merchant?.website_domain) return null;

  const logoResult = await fetchLogoViaApi(merchant.website_domain);
  if (!logoResult) return null;

  const storagePath = await uploadMerchantLogo(
    serviceClient,
    merchantId,
    "logo_dev",
    logoResult.bytes,
    logoResult.mimeType,
  );

  const expiresAt = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString();
  const asset = await upsertAsset(serviceClient, {
    merchantId,
    provider: "logo_dev",
    providerRef: merchant.website_domain,
    storagePath,
    mimeType: logoResult.mimeType,
    expiresAt,
  });

  // Best-effort write-back: sets merchants.logo_asset_id so the search API
  // can return signed URLs without re-fetching asset rows. Non-fatal: if this
  // fails the asset record still exists and getAsset() will find it next time.
  // Retry is safe — updateMerchantLogoAsset uses IS NULL guard, so a re-run
  // cannot overwrite a manually-confirmed logo_asset_id.
  await updateMerchantLogoAsset(serviceClient, merchantId, asset.id).catch((err: unknown) => {
    console.error("[merchant-logo] logo_asset_id write-back failed; asset is durable in merchant_assets", {
      merchantId,
      assetId: asset.id,
      error: err instanceof Error ? err.message : String(err),
    });
  });

  return getMerchantLogoSignedUrl(serviceClient, storagePath);
}

/** Builds a domain hint from a raw transaction note/description. */
export function inferDomainFromRawText(text: string): string | null {
  return extractDomainHint(text);
}
