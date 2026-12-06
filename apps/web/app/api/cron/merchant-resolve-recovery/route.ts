/**
 * GET|POST /api/cron/merchant-resolve-recovery
 *
 * Processes unresolved transactions (merchant IS NOT NULL but merchant_identity_id IS NULL)
 * in batches of up to 50, oldest-first. Calls resolveMerchant and links high-confidence
 * matches. Low-confidence and no-match records are left for future runs or manual backfill.
 *
 * Secured with CRON_SECRET or SUPABASE_CRON_SECRET. Safe to run repeatedly — only links
 * records that are still unresolved (idempotent). Never overwrites a confirmed identity.
 */

import { NextResponse } from "next/server";
import { createServiceRoleClient, linkTransactionMerchant } from "@spencare/domain-infra";
import { resolveMerchant } from "@spencare/domain-application";
import type { TypedSupabaseClient } from "@spencare/domain-infra";

export const dynamic = "force-dynamic";

const BATCH_SIZE = 50;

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

async function runRecovery() {
  const serviceClient = createServiceRoleClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
  ) as TypedSupabaseClient;

  // Oldest-first so each run makes forward progress and can be safely re-run
  const { data: rows, error } = await serviceClient
    .from("transactions")
    .select("id, user_id, merchant")
    .is("merchant_identity_id", null)
    .is("deleted_at", null)
    .in("type", ["income", "expense"])
    .not("merchant", "is", null)
    .order("created_at", { ascending: true })
    .limit(BATCH_SIZE);

  if (error) throw new Error(`DB query failed: ${String(error)}`);

  let linked = 0;
  let skipped = 0;
  let errors = 0;

  for (const row of rows ?? []) {
    try {
      const resolution = await resolveMerchant(serviceClient, row.user_id, { rawName: row.merchant as string });
      if (resolution?.confidence === "high") {
        await linkTransactionMerchant(serviceClient, row.user_id, row.id, resolution.merchant.id);
        linked++;
      } else {
        skipped++;
      }
    } catch (e) {
      errors++;
      console.error("[merchant-resolve-recovery] failed", {
        transactionId: row.id,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }

  return { claimed: rows?.length ?? 0, linked, skipped, errors };
}

export async function GET(request: Request) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const result = await runRecovery();
    return NextResponse.json(result);
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}

export async function POST(request: Request) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const result = await runRecovery();
    return NextResponse.json(result);
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
