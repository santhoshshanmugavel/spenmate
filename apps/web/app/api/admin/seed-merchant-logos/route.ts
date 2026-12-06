/**
 * POST /api/admin/seed-merchant-logos
 *
 * Fetches logos from Logo.dev for shared merchants that have a website_domain
 * but no cached logo asset, then stores them in Supabase Storage.
 *
 * Secured with CRON_SECRET or SUPABASE_CRON_SECRET (same pattern as daily-summary).
 * POST-only. Dry-run makes zero writes and zero
 * Logo.dev calls. Live mode is idempotent (skips already-seeded merchants),
 * resumable (fetch only un-seeded rows), and rate-limit-aware (700ms inter-
 * request delay; 100 req/min Logo.dev limit → 600ms minimum).
 *
 * Logo.dev Community plan: 500 credits/month, 2 credits per logo fetch.
 */

import { NextResponse } from "next/server";
import { createServiceRoleClient } from "@spencare/domain-infra";
import {
  fetchLogoWithOutcome,
  uploadMerchantLogo,
  upsertAsset,
  updateMerchantLogoAsset,
} from "@spencare/domain-infra";

export const dynamic = "force-dynamic";
export const maxDuration = 60; // extends Vercel function timeout to 60s

// This endpoint is NOT called via pg_net/pg_cron — it is a manual admin endpoint only.
// maxDuration=60 is the actual limit. Per-merchant work: Logo.dev fetch + download +
// Storage upload + DB write ≈ 1–2s. MAX_BATCH=6 at 700ms sleep = ~6–12s total, well within 60s.
const MAX_BATCH = 6;
const DEFAULT_BATCH = 6;
// 100 req/min rate limit → 600ms minimum; 700ms adds safety margin
const INTER_REQUEST_MS = 700;

type SeedableRow = { id: string; canonical_name: string; website_domain: string };
type MerchantOutcome = { merchantId: string; name: string; domain: string; outcome: string };

function verifyCronAuth(request: Request): boolean {
  const auth = request.headers.get("authorization");
  if (!auth) return false;
  const cronSecret = process.env.CRON_SECRET;
  const supabaseCronSecret = process.env.SUPABASE_CRON_SECRET;
  return (
    (!!cronSecret && auth === `Bearer ${cronSecret}`) ||
    (!!supabaseCronSecret && auth === `Bearer ${supabaseCronSecret}`)
  );
}

export async function POST(request: Request) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (typeof body !== "object" || body === null) {
    return NextResponse.json({ error: "Body must be a JSON object" }, { status: 400 });
  }
  const { dryRun, batchSize: rawBatch } = body as { dryRun?: unknown; batchSize?: unknown };
  if (typeof dryRun !== "boolean") {
    return NextResponse.json({ error: "dryRun (boolean) is required" }, { status: 400 });
  }
  const batchSize = typeof rawBatch === "number"
    ? Math.min(Math.max(1, Math.floor(rawBatch)), MAX_BATCH)
    : DEFAULT_BATCH;

  const serviceClient = createServiceRoleClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
  );

  // Fetch seedable merchants: shared (user_id IS NULL), domain present, logo not yet seeded
  const { data: merchants, error: fetchError } = await (serviceClient as never as {
    from: (t: string) => {
      select: (c: string) => {
        is: (k: string, v: null) => {
          not: (k: string, op: string, v: null) => {
            is: (k: string, v: null) => {
              limit: (n: number) => Promise<{ data: SeedableRow[] | null; error: unknown }>
            }
          }
        }
      }
    }
  }).from("merchants")
    .select("id, canonical_name, website_domain")
    .is("user_id", null)
    .not("website_domain", "is", null)
    .is("logo_asset_id", null)
    .limit(batchSize);

  if (fetchError) {
    return NextResponse.json({ error: "DB query failed", detail: String(fetchError) }, { status: 500 });
  }

  const rows = merchants ?? [];

  if (dryRun) {
    return NextResponse.json({
      dryRun: true,
      hasApiKey: !!process.env.LOGO_DEV_API_KEY,
      merchantsWithoutLogos: rows.length,
      creditsEstimate: rows.length * 2,
      merchants: rows.map((m) => ({ id: m.id, name: m.canonical_name, domain: m.website_domain })),
    });
  }

  // Live mode: fetch → upload → upsert asset → write-back FK
  const results: MerchantOutcome[] = [];
  let stoppedAt402 = false;

  for (const merchant of rows) {
    if (stoppedAt402) {
      results.push({ merchantId: merchant.id, name: merchant.canonical_name, domain: merchant.website_domain, outcome: "skipped_quota" });
      continue;
    }

    const fetchOutcome = await fetchLogoWithOutcome(merchant.website_domain);

    if (fetchOutcome.status === "quota_exceeded") {
      stoppedAt402 = true;
      results.push({ merchantId: merchant.id, name: merchant.canonical_name, domain: merchant.website_domain, outcome: "quota_exceeded" });
      continue;
    }

    if (fetchOutcome.status === "rate_limited") {
      results.push({ merchantId: merchant.id, name: merchant.canonical_name, domain: merchant.website_domain, outcome: "rate_limited" });
      await sleep(2000); // extra back-off on rate limit
      continue;
    }

    if (fetchOutcome.status !== "ok") {
      const detail = fetchOutcome.status === "error" && fetchOutcome.httpStatus
        ? `error:${fetchOutcome.httpStatus}`
        : fetchOutcome.status;
      results.push({ merchantId: merchant.id, name: merchant.canonical_name, domain: merchant.website_domain, outcome: detail });
      await sleep(INTER_REQUEST_MS);
      continue;
    }

    try {
      const { result } = fetchOutcome;
      const storagePath = await uploadMerchantLogo(serviceClient, merchant.id, "logo_dev", result.bytes, result.mimeType);
      const expiresAt = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString();
      const asset = await upsertAsset(serviceClient, {
        merchantId: merchant.id,
        provider: "logo_dev",
        providerRef: merchant.website_domain,
        storagePath,
        mimeType: result.mimeType,
        expiresAt,
      });
      await updateMerchantLogoAsset(serviceClient, merchant.id, asset.id);
      results.push({ merchantId: merchant.id, name: merchant.canonical_name, domain: merchant.website_domain, outcome: "success" });
    } catch (e) {
      results.push({ merchantId: merchant.id, name: merchant.canonical_name, domain: merchant.website_domain, outcome: `error: ${String(e)}` });
    }

    await sleep(INTER_REQUEST_MS);
  }

  const succeeded = results.filter((r) => r.outcome === "success").length;
  const skipped = results.filter((r) => r.outcome === "skipped_quota").length;
  const failed = results.filter((r) => r.outcome !== "success" && r.outcome !== "skipped_quota").length;

  return NextResponse.json({
    dryRun: false,
    batchSize,
    processed: results.length,
    succeeded,
    skipped,
    failed,
    stoppedAt402,
    results,
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
