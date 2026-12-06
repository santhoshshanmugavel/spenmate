/**
 * GET /api/admin/merchant-backfill
 *
 * Dry-run only. Never modifies any data.
 * Secured with CRON_SECRET (Bearer token).
 *
 * Returns a report of:
 * - Merchant registry coverage: shared merchants with/without logos,
 *   logo_dev asset processing status (never processed / processed / failed)
 * - Total transactions without a merchant_identity_id that have merchant text
 * - Top 50 unique raw merchant names by frequency
 * - Per-name: how many transactions, and whether it resolves to a known merchant
 *   via exact normalized-name match or fuzzy Levenshtein ≤ 2 against the shared
 *   curated registry.
 *
 * No writes, no Logo.dev calls, no LOGO_DEV_API_KEY access.
 */

import { NextResponse } from "next/server";
import { createServiceRoleClient } from "@spencare/domain-infra";
import { normalizeMerchantName, levenshteinDistance } from "@spencare/domain-core";
import type { SupabaseClient } from "@supabase/supabase-js";

export const dynamic = "force-dynamic";

interface MerchantCoverage {
  sharedMerchants: { total: number; withLogo: number; withoutLogo: number };
  logoAssets: { total: number; withStoragePath: number; failed: number; neverProcessed: number };
}

interface BackfillCandidate {
  rawName: string;
  transactionCount: number;
  normalizedName: string;
  resolvedTo: string | null;
  confidence: "high" | "low" | "none";
}

export async function GET(request: Request) {
  const auth = request.headers.get("authorization") ?? "";
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || auth !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const sb = createServiceRoleClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
  ) as unknown as SupabaseClient;

  // ── Merchant coverage ────────────────────────────────────────────────────────
  const [
    { count: totalShared },
    { count: sharedWithLogo },
    { count: assetsWithPath },
    { count: assetsFailed },
  ] = await Promise.all([
    sb.from("merchants").select("id", { count: "exact", head: true }).is("user_id", null),
    sb.from("merchants").select("id", { count: "exact", head: true }).is("user_id", null).not("logo_asset_id", "is", null),
    sb.from("merchant_assets").select("id", { count: "exact", head: true }).eq("provider", "logo_dev").not("storage_path", "is", null),
    sb.from("merchant_assets").select("id", { count: "exact", head: true }).eq("provider", "logo_dev").is("storage_path", null),
  ]);
  const totalSharedN = totalShared ?? 0;
  const sharedWithLogoN = sharedWithLogo ?? 0;
  const totalAssetsN = (assetsWithPath ?? 0) + (assetsFailed ?? 0);
  const merchantCoverage: MerchantCoverage = {
    sharedMerchants: {
      total: totalSharedN,
      withLogo: sharedWithLogoN,
      withoutLogo: totalSharedN - sharedWithLogoN,
    },
    logoAssets: {
      total: totalAssetsN,
      withStoragePath: assetsWithPath ?? 0,
      failed: assetsFailed ?? 0,
      neverProcessed: Math.max(0, totalSharedN - totalAssetsN),
    },
  };

  // Fetch up to 2000 unmapped transactions that have merchant text (read-only)
  const { data: rows, error } = await sb
    .from("transactions")
    .select("merchant")
    .is("deleted_at", null)
    .is("merchant_identity_id", null)
    .not("merchant", "is", null)
    .limit(2000);

  if (error) {
    return NextResponse.json({ error: "DB query failed", detail: String(error) }, { status: 500 });
  }

  const allRows: { merchant: string }[] = (rows ?? []).filter((r): r is { merchant: string } => !!r.merchant);

  // Aggregate by raw merchant name
  const freq = new Map<string, number>();
  for (const { merchant } of allRows) {
    freq.set(merchant, (freq.get(merchant) ?? 0) + 1);
  }
  const topNames = [...freq.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 50)
    .map(([name, count]) => ({ name, count }));

  // Fetch shared curated merchants for matching (read-only)
  const { data: sharedMerchants } = await sb
    .from("merchants")
    .select("canonical_name, normalized_name")
    .is("user_id", null);

  const registry: { canonical_name: string; normalized_name: string }[] = sharedMerchants ?? [];

  // Match each top name against the registry
  const candidates: BackfillCandidate[] = topNames.map(({ name, count }) => {
    const norm = normalizeMerchantName(name);
    if (!norm) return { rawName: name, transactionCount: count, normalizedName: "", resolvedTo: null, confidence: "none" };

    const exact = registry.find((m) => m.normalized_name === norm);
    if (exact) return { rawName: name, transactionCount: count, normalizedName: norm, resolvedTo: exact.canonical_name, confidence: "high" };

    if (norm.length >= 3) {
      let best: { canonical_name: string; normalized_name: string } | null = null;
      let bestDist = 3;
      let ambiguous = false;
      for (const m of registry) {
        const d = levenshteinDistance(m.normalized_name, norm, 2);
        if (d < bestDist) { best = m; bestDist = d; ambiguous = false; }
        else if (d === bestDist) { ambiguous = true; }
      }
      if (best && !ambiguous) {
        return { rawName: name, transactionCount: count, normalizedName: norm, resolvedTo: best.canonical_name, confidence: "low" };
      }
    }

    return { rawName: name, transactionCount: count, normalizedName: norm, resolvedTo: null, confidence: "none" };
  });

  const resolvable = candidates.filter((c) => c.resolvedTo !== null);
  const unresolvable = candidates.filter((c) => c.resolvedTo === null);

  return NextResponse.json({
    dryRun: true,
    note: "Read-only. No data was modified. Rows scanned limited to 2000.",
    merchantCoverage,
    summary: {
      scannedTransactions: allRows.length,
      uniqueMerchantNames: topNames.length,
      resolvableNames: resolvable.length,
      unresolvableNames: unresolvable.length,
      estimatedMappableTransactions: resolvable.reduce((s, c) => s + c.transactionCount, 0),
    },
    resolvable: resolvable.slice(0, 20),
    unresolvable: unresolvable.slice(0, 20),
  });
}
