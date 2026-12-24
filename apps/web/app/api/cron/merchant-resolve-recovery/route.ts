/**
 * GET|POST /api/cron/merchant-resolve-recovery
 *
 * Advances the service-role-only, checkpointed exact-match backfill. Unresolved
 * rows do not prevent later transactions from being examined.
 *
 * Secured with CRON_SECRET or SUPABASE_CRON_SECRET. Safe to run repeatedly — only links
 * records that are still unresolved (idempotent). Never overwrites a confirmed identity.
 */

import { NextResponse } from "next/server";
import { createServiceRoleClient } from "@spencare/domain-infra";
import type { TypedSupabaseClient } from "@spencare/domain-infra";

export const dynamic = "force-dynamic";

const BATCH_SIZE = 200;
const MAX_BATCHES = 5;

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

  const rpcClient = serviceClient as unknown as {
    rpc: (name: string, args: { p_limit: number }) => Promise<{
      data: { scanned: number; linked: number; unresolved: number; errors: number; cycle_finished: boolean } | null;
      error: unknown;
    }>;
  };
  let claimed = 0;
  let linked = 0;
  let skipped = 0;
  let errors = 0;
  let cycleFinished = false;
  for (let i = 0; i < MAX_BATCHES; i++) {
    const { data, error } = await rpcClient.rpc("run_merchant_backfill_batch", { p_limit: BATCH_SIZE });
    if (error || !data) throw new Error("Merchant backfill batch failed");
    claimed += data.scanned;
    linked += data.linked;
    skipped += data.unresolved;
    errors += data.errors;
    cycleFinished = data.cycle_finished;
    if (cycleFinished) break;
  }
  return { claimed, linked, skipped, errors, cycleFinished };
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
