import { NextResponse, type NextRequest } from "next/server";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";

function authorize(request: NextRequest): boolean {
  const expected = process.env.CRON_SECRET;
  if (!expected) return false;
  return request.headers.get("authorization") === `Bearer ${expected}`;
}

async function runRecovery(): Promise<{
  claimed:  number;
  processed: number;
  errors:   number;
}> {
  const serviceClient = createServiceRoleSupabaseClient();

  const { claimCaptureRetries, processClaimedOutboxJob } = await import(
    "@spencare/domain-application"
  );

  // Atomically claim a bounded batch of retryable outbox rows.
  // claim_capture_retries also reclaims expired-lease processing rows and
  // dead-letters any exhausted orphaned rows before returning claimable ones.
  let jobs: Awaited<ReturnType<typeof claimCaptureRetries>>;
  try {
    jobs = await claimCaptureRetries(serviceClient, 50, 600);
  } catch (err) {
    console.error("[smart-save-recovery] claim failed:", err);
    return { claimed: 0, processed: 0, errors: 1 };
  }

  if (jobs.length === 0) return { claimed: 0, processed: 0, errors: 0 };

  const serviceCtx = {
    userId:              "",
    email:               "",
    supabase:            serviceClient,
    serviceRoleSupabase: serviceClient,
  };

  let processed = 0;
  let errors    = 0;

  for (const job of jobs) {
    try {
      await processClaimedOutboxJob(serviceCtx, job);
      processed++;
    } catch (err) {
      console.error(`[smart-save-recovery] job=${job.id} user=${job.user_id}`, err);
      errors++;
    }
  }

  return { claimed: jobs.length, processed, errors };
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
