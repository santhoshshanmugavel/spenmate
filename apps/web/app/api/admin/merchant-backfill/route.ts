/**
 * GET /api/admin/merchant-backfill  — dry-run analysis only, no writes.
 * POST /api/admin/merchant-backfill — applies merchant identity links.
 *
 * Both secured with CRON_SECRET (Bearer token). Do not expose publicly.
 *
 * POST body: { dryRun?: boolean, limit?: number, offset?: number,
 *              target?: "transactions" | "bills" | "commitments" | "all" }
 * POST safety:
 *   - Only fetches records WHERE merchant_identity_id IS NULL (never overwrites confirmed)
 *   - Only links confidence === "high" resolutions (ambiguous/low remain unresolved)
 *   - dryRun defaults to true; pass dryRun: false explicitly to apply changes
 *   - limit defaults to 50, max 500; use offset for pagination / resumability
 *   - Each record failure is caught individually — partial failures never abort the batch
 *   - Returns a full audit record for every row processed
 */

import { NextResponse } from "next/server";
import { createServiceRoleClient, linkTransactionMerchant, updateBillDefinition, updatePlannedCommitment, upsertMerchantByNormalizedName } from "@spencare/domain-infra";
import { resolveMerchant } from "@spencare/domain-application";
import type { TypedSupabaseClient } from "@spencare/domain-infra";
import { normalizeMerchantName, levenshteinDistance } from "@spencare/domain-core";
import { logoDevCandidateMatches } from "../../../../lib/logo-dev-merchant-matcher";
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

  // Fetch up to 2000 unmapped transactions — includes item_name fallback for empty merchant
  const { data: rows, error } = await sb
    .from("transactions")
    .select("merchant, item_name")
    .is("deleted_at", null)
    .is("merchant_identity_id", null)
    .or("merchant.not.is.null,item_name.not.is.null")
    .limit(2000);

  if (error) {
    return NextResponse.json({ error: "DB query failed", detail: String(error) }, { status: 500 });
  }

  const allRows: { effectiveName: string }[] = (rows ?? [])
    .map(r => ({ effectiveName: (r.merchant as string | null)?.trim() || (r.item_name as string | null)?.trim() || "" }))
    .filter(r => r.effectiveName.length > 0);

  // Aggregate by effective name (merchant or item_name fallback)
  const freq = new Map<string, number>();
  for (const { effectiveName } of allRows) {
    freq.set(effectiveName, (freq.get(effectiveName) ?? 0) + 1);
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

  // Match each top name against the registry (mirrors POST resolution logic)
  const candidates: BackfillCandidate[] = topNames.map(({ name, count }) => {
    const tryMatch = (n: string): { resolvedTo: string; confidence: "high" | "low" } | null => {
      const norm = normalizeMerchantName(n);
      if (!norm) return null;

      const exact = registry.find((m) => m.normalized_name === norm);
      if (exact) return { resolvedTo: exact.canonical_name, confidence: "high" };

      if (norm.length >= 3) {
        let best: { canonical_name: string; normalized_name: string } | null = null;
        let bestDist = 3;
        let ambiguous = false;
        for (const m of registry) {
          const d = levenshteinDistance(m.normalized_name, norm, 2);
          if (d < bestDist) { best = m; bestDist = d; ambiguous = false; }
          else if (d === bestDist) { ambiguous = true; }
        }
        if (best && !ambiguous) return { resolvedTo: best.canonical_name, confidence: "low" };
      }
      return null;
    };

    const norm = normalizeMerchantName(name) ?? "";
    let match = tryMatch(name);

    // Prefix fallback: try first word for multi-word item names (e.g. "Youtube Premium Membership")
    if (!match) {
      const firstWord = name.split(/\s+/)[0] ?? "";
      if (firstWord.length >= 3 && firstWord !== name) {
        const prefixMatch = tryMatch(firstWord);
        if (prefixMatch?.confidence === "high") match = prefixMatch;
      }
    }

    if (match) return { rawName: name, transactionCount: count, normalizedName: norm, resolvedTo: match.resolvedTo, confidence: match.confidence };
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

// ---------------------------------------------------------------------------
// POST — applies merchant identity links in bulk
// ---------------------------------------------------------------------------

type BackfillTarget = "transactions" | "bills" | "commitments" | "all";

interface AuditEntry {
  target: string;
  id: string;
  userId: string;
  rawName: string;
  resolution: string;
  outcome: "linked" | "dry_run" | "skipped_low_confidence" | "skipped_no_match" | "error";
  error?: string;
}

/**
 * Looks up a domain via Logo.dev Search (method=match) for a known merchant name.
 * Uses sk_ API key — server-side only. Returns null if no high-confidence match
 * or if the API key is missing/unavailable (rate limit, error).
 *
 * Uses logoDevCandidateMatches for strict name comparison — rejects generic terms,
 * short-name false matches, and low-edit-distance ambiguities.
 */
async function logoDevMatchDomain(name: string): Promise<string | null> {
  const apiKey = process.env.LOGO_DEV_API_KEY;
  if (!apiKey || !name.trim()) return null;
  try {
    // Fetch top 3 candidates to maximise match probability while keeping cost low.
    const url = `https://api.logo.dev/v2/search?q=${encodeURIComponent(name)}&method=match&limit=3`;
    const resp = await fetch(url, { headers: { Authorization: `Bearer ${apiKey}` } });
    if (!resp.ok) return null; // 429 rate limit or server error — degrade gracefully
    const json = await resp.json() as { data?: Array<{ name: string; domain: string }> };
    for (const candidate of json.data ?? []) {
      if (logoDevCandidateMatches(name, candidate.name, candidate.domain)) {
        return candidate.domain;
      }
    }
    return null;
  } catch { return null; }
}

export async function POST(request: Request) {
  const auth = request.headers.get("authorization");
  const cronSecret = process.env.CRON_SECRET;
  const supabaseCronSecret = process.env.SUPABASE_CRON_SECRET;
  const isAuthorized =
    (!!cronSecret && auth === `Bearer ${cronSecret}`) ||
    (!!supabaseCronSecret && auth === `Bearer ${supabaseCronSecret}`);
  if (!isAuthorized) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (typeof body !== "object" || body === null) {
    return NextResponse.json({ error: "Body must be a JSON object" }, { status: 400 });
  }

  const {
    dryRun: rawDryRun,
    limit: rawLimit,
    offset: rawOffset,
    target: rawTarget,
    useLogoSearch: rawUseLogoSearch,
  } = body as { dryRun?: unknown; limit?: unknown; offset?: unknown; target?: unknown; useLogoSearch?: unknown };

  // dryRun defaults to true — caller must pass false explicitly
  const dryRun = rawDryRun === false ? false : true;
  // useLogoSearch defaults to false — Logo.dev API credits consumed per call
  const useLogoSearch = rawUseLogoSearch === true;
  const limit = typeof rawLimit === "number" ? Math.min(Math.max(1, Math.floor(rawLimit)), 500) : 50;
  const offset = typeof rawOffset === "number" ? Math.max(0, Math.floor(rawOffset)) : 0;
  const target: BackfillTarget =
    rawTarget === "transactions" || rawTarget === "bills" || rawTarget === "commitments" || rawTarget === "all"
      ? rawTarget
      : "all";

  const serviceClient = createServiceRoleClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
  ) as TypedSupabaseClient;

  const audit: AuditEntry[] = [];

  // ---- transactions --------------------------------------------------------
  if (target === "transactions" || target === "all") {
    const { data: txns, error: txnErr } = await serviceClient
      .from("transactions")
      .select("id, user_id, merchant, item_name")
      .is("merchant_identity_id", null)
      .is("deleted_at", null)
      .in("type", ["income", "expense"])
      // Include rows with any non-null text field — empty-string merchant falls back to item_name
      .or("merchant.not.is.null,item_name.not.is.null")
      .range(offset, offset + limit - 1);

    if (txnErr) {
      return NextResponse.json({ error: "DB query failed (transactions)", detail: String(txnErr) }, { status: 500 });
    }

    for (const row of txns ?? []) {
      // Prefer merchant field; fall back to item_name when merchant is null or empty string
      const rawName = (row.merchant as string | null)?.trim() || (row.item_name as string | null)?.trim() || "";
      if (!rawName) continue;
      let entry: AuditEntry = { target: "transaction", id: row.id, userId: row.user_id, rawName, resolution: "none", outcome: "skipped_no_match" };
      try {
        let resolution = await resolveMerchant(serviceClient, row.user_id, { rawName });

        // For multi-word item names (e.g. "Youtube Premium Membership"), try the first
        // word as a brand-prefix lookup. Only accepts high-confidence matches to stay safe.
        if (!resolution) {
          const firstWord = rawName.split(/\s+/)[0] ?? "";
          if (firstWord.length >= 3 && firstWord !== rawName) {
            const prefixRes = await resolveMerchant(serviceClient, row.user_id, { rawName: firstWord });
            if (prefixRes?.confidence === "high") resolution = prefixRes;
          }
        }

        if (resolution) {
          entry.resolution = resolution.merchant.canonical_name;
          entry.outcome = resolution.confidence === "high" ? (dryRun ? "dry_run" : "linked") : "skipped_low_confidence";
          if (!dryRun && resolution.confidence === "high") {
            await linkTransactionMerchant(serviceClient, row.user_id, row.id, resolution.merchant.id);
          }
        } else if (useLogoSearch) {
          const domain = await logoDevMatchDomain(rawName);
          if (domain) {
            if (dryRun) {
              // Dry-run: report proposed domain only — no DB writes
              entry.resolution = `logodev:${domain}`;
              entry.outcome = "dry_run";
            } else {
              const norm = normalizeMerchantName(rawName) || rawName.toLowerCase().trim();
              const created = await upsertMerchantByNormalizedName(serviceClient, row.user_id, {
                userId: row.user_id, canonicalName: rawName, normalizedName: norm,
                entityType: "business", identitySource: "backfill",
                verificationStatus: "unverified", websiteDomain: domain,
              });
              entry.resolution = created.canonical_name;
              entry.outcome = "linked";
              await linkTransactionMerchant(serviceClient, row.user_id, row.id, created.id);
            }
          }
        }
      } catch (e) {
        entry.outcome = "error";
        entry.error = e instanceof Error ? e.message : String(e);
      }
      audit.push(entry);
    }
  }

  // ---- bills ---------------------------------------------------------------
  if (target === "bills" || target === "all") {
    const { data: bills, error: billErr } = await serviceClient
      .from("bill_definitions")
      .select("id, user_id, merchant_pattern")
      .is("merchant_identity_id", null)
      .is("deleted_at", null)
      .not("merchant_pattern", "is", null)
      .range(offset, offset + limit - 1);

    if (billErr) {
      return NextResponse.json({ error: "DB query failed (bills)", detail: String(billErr) }, { status: 500 });
    }

    for (const row of bills ?? []) {
      const rawName = row.merchant_pattern as string;
      let entry: AuditEntry = { target: "bill", id: row.id, userId: row.user_id, rawName, resolution: "none", outcome: "skipped_no_match" };
      try {
        const resolution = await resolveMerchant(serviceClient, row.user_id, { rawName });
        if (resolution) {
          entry.resolution = resolution.merchant.canonical_name;
          entry.outcome = resolution.confidence === "high" ? (dryRun ? "dry_run" : "linked") : "skipped_low_confidence";
          if (!dryRun && resolution.confidence === "high") {
            await updateBillDefinition(serviceClient, row.user_id, row.id, { merchantIdentityId: resolution.merchant.id });
          }
        } else if (useLogoSearch) {
          const domain = await logoDevMatchDomain(rawName);
          if (domain) {
            if (dryRun) {
              entry.resolution = `logodev:${domain}`;
              entry.outcome = "dry_run";
            } else {
              const norm = normalizeMerchantName(rawName) || rawName.toLowerCase().trim();
              const created = await upsertMerchantByNormalizedName(serviceClient, row.user_id, {
                userId: row.user_id, canonicalName: rawName, normalizedName: norm,
                entityType: "business", identitySource: "backfill",
                verificationStatus: "unverified", websiteDomain: domain,
              });
              entry.resolution = created.canonical_name;
              entry.outcome = "linked";
              await updateBillDefinition(serviceClient, row.user_id, row.id, { merchantIdentityId: created.id });
            }
          }
        }
      } catch (e) {
        entry.outcome = "error";
        entry.error = e instanceof Error ? e.message : String(e);
      }
      audit.push(entry);
    }
  }

  // ---- commitments ---------------------------------------------------------
  if (target === "commitments" || target === "all") {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: commitments, error: cmtErr } = await (serviceClient.from("planned_commitments") as any)
      .select("id, user_id, name")
      .is("merchant_identity_id", null)
      .is("deleted_at", null)
      .not("name", "is", null)
      .range(offset, offset + limit - 1);

    if (cmtErr) {
      return NextResponse.json({ error: "DB query failed (commitments)", detail: String(cmtErr) }, { status: 500 });
    }

    for (const row of (commitments ?? []) as { id: string; user_id: string; name: string }[]) {
      let entry: AuditEntry = { target: "commitment", id: row.id, userId: row.user_id, rawName: row.name, resolution: "none", outcome: "skipped_no_match" };
      try {
        const resolution = await resolveMerchant(serviceClient, row.user_id, { rawName: row.name });
        if (resolution) {
          entry.resolution = resolution.merchant.canonical_name;
          entry.outcome = resolution.confidence === "high" ? (dryRun ? "dry_run" : "linked") : "skipped_low_confidence";
          if (!dryRun && resolution.confidence === "high") {
            await updatePlannedCommitment(serviceClient, row.user_id, row.id, { merchantIdentityId: resolution.merchant.id });
          }
        } else if (useLogoSearch) {
          const domain = await logoDevMatchDomain(row.name);
          if (domain) {
            if (dryRun) {
              entry.resolution = `logodev:${domain}`;
              entry.outcome = "dry_run";
            } else {
              const norm = normalizeMerchantName(row.name) || row.name.toLowerCase().trim();
              const created = await upsertMerchantByNormalizedName(serviceClient, row.user_id, {
                userId: row.user_id, canonicalName: row.name, normalizedName: norm,
                entityType: "business", identitySource: "backfill",
                verificationStatus: "unverified", websiteDomain: domain,
              });
              entry.resolution = created.canonical_name;
              entry.outcome = "linked";
              await updatePlannedCommitment(serviceClient, row.user_id, row.id, { merchantIdentityId: created.id });
            }
          }
        }
      } catch (e) {
        entry.outcome = "error";
        entry.error = e instanceof Error ? e.message : String(e);
      }
      audit.push(entry);
    }
  }

  const summary = {
    dryRun,
    target,
    limit,
    offset,
    total: audit.length,
    linked: audit.filter((a) => a.outcome === "linked").length,
    dry_run: audit.filter((a) => a.outcome === "dry_run").length,
    skipped_low_confidence: audit.filter((a) => a.outcome === "skipped_low_confidence").length,
    skipped_no_match: audit.filter((a) => a.outcome === "skipped_no_match").length,
    errors: audit.filter((a) => a.outcome === "error").length,
  };

  return NextResponse.json({ summary, audit });
}
