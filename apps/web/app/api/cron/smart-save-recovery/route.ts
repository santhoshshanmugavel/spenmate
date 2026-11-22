import { NextResponse, type NextRequest } from "next/server";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";

function authorize(request: NextRequest): boolean {
  const expected = process.env.CRON_SECRET;
  if (!expected) return false;
  return request.headers.get("authorization") === `Bearer ${expected}`;
}

async function runRecovery(): Promise<{ processed: number; errors: number }> {
  const serviceClient = createServiceRoleSupabaseClient();

  // Find distinct users + currencies with uncompleted failed outbox rows.
  // 'failed' only: 'pending' rows are written for every successful event and must not be retried.
  const { data: rows, error } = await serviceClient
    .from("smart_save_outbox")
    .select("user_id, event_id, smart_save_events!inner(currency)")
    .eq("status", "failed")
    .lt("attempts", 5)
    .limit(500);

  if (error || !rows) {
    console.error("[smart-save-recovery] outbox query failed:", error);
    return { processed: 0, errors: 1 };
  }

  // Build a deduplicated set of (user_id, currency) pairs.
  const pairs = new Map<string, string>();
  for (const row of rows) {
    const currency = (row.smart_save_events as { currency: string } | null)?.currency;
    if (currency) {
      pairs.set(`${row.user_id}:${currency}`, row.user_id);
    }
  }

  if (pairs.size === 0) return { processed: 0, errors: 0 };

  const { processFailedCaptureRetries } = await import(
    "@spencare/domain-application"
  );

  let processed = 0;
  let errors = 0;

  for (const key of pairs.keys()) {
    const [userId, currency] = key.split(":");
    const ctx = {
      userId,
      email: "",
      supabase: serviceClient,
      serviceRoleSupabase: serviceClient,
    };
    try {
      await processFailedCaptureRetries(ctx, currency);
      processed++;
    } catch (err) {
      console.error(`[smart-save-recovery] user=${userId} currency=${currency}`, err);
      errors++;
    }
  }

  return { processed, errors };
}

export async function GET(request: NextRequest) {
  if (!process.env.CRON_SECRET) {
    return NextResponse.json({ error: "Scheduler not configured." }, { status: 503 });
  }
  if (!authorize(request)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  const result = await runRecovery();
  return NextResponse.json(result);
}

// POST allows manual triggering for testing (same auth requirement).
export async function POST(request: NextRequest) {
  if (!process.env.CRON_SECRET) {
    return NextResponse.json({ error: "Scheduler not configured." }, { status: 503 });
  }
  if (!authorize(request)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  const result = await runRecovery();
  return NextResponse.json({ source: "manual", ...result });
}
