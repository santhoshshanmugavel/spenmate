import { NextResponse, type NextRequest } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";
import { getManagedAiQuotaUsed, getActiveEncryptedCredential, getProfile } from "@spencare/domain-infra";
import { DEFAULT_AI_DAILY_LIMIT } from "@spencare/ai";
import { computeQuotaPeriod, formatResetTime } from "@spencare/ai";

export interface QuotaStatusResponse {
  /** Whether the user is on managed OpenCode Console (no BYOK configured). */
  isManagedPath: boolean;
  /** Configured daily limit (or null if BYOK — quota does not apply). */
  limit: number | null;
  /** Messages used in the current period (null if BYOK). */
  used: number | null;
  /** Remaining messages (null if BYOK). */
  remaining: number | null;
  /** ISO timestamp of the next reset (null if BYOK). */
  resetAt: string | null;
  /** IANA timezone used for the period (null if BYOK). */
  timezone: string | null;
  /** Short timezone abbreviation, e.g. "IST" (null if BYOK). */
  timezoneAbbr: string | null;
  /** True if no valid timezone was saved and UTC was used as fallback. */
  isUtcFallback: boolean;
  /** Human-readable reset description, e.g. "12:00 AM IST on Dec 25". */
  resetDescription: string | null;
  /** Local date string "YYYY-MM-DD" for the current period. */
  periodDate: string | null;
  /** True if limit is reached and no more managed messages can be sent. */
  isExhausted: boolean;
  /** True if usage >= 80% of limit (near-limit warning threshold). */
  isNearLimit: boolean;
}

const NEAR_LIMIT_THRESHOLD = 0.8;

export async function GET(_request: NextRequest): Promise<NextResponse> {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Not authenticated." }, { status: 401 });
  }

  const serviceSupabase = createServiceRoleSupabaseClient();

  // Check if user has BYOK configured — if yes, quota does not apply.
  const credential = await getActiveEncryptedCredential(serviceSupabase, user.id).catch(() => null);
  if (credential) {
    return NextResponse.json({
      isManagedPath: false,
      limit: null,
      used: null,
      remaining: null,
      resetAt: null,
      timezone: null,
      timezoneAbbr: null,
      isUtcFallback: false,
      resetDescription: null,
      periodDate: null,
      isExhausted: false,
      isNearLimit: false,
    } satisfies QuotaStatusResponse);
  }

  // Managed path — read quota status.
  const managedKeyPresent = !!process.env.OPENCODE_API_KEY?.trim();
  if (!managedKeyPresent) {
    // No managed key configured; quota info is not meaningful.
    return NextResponse.json({
      isManagedPath: false,
      limit: null,
      used: null,
      remaining: null,
      resetAt: null,
      timezone: null,
      timezoneAbbr: null,
      isUtcFallback: false,
      resetDescription: null,
      periodDate: null,
      isExhausted: false,
      isNearLimit: false,
    } satisfies QuotaStatusResponse);
  }

  let timezone: string | null = null;
  try {
    const profile = await getProfile(supabase, user.id);
    timezone = profile?.timezone ?? null;
  } catch { timezone = null; }

  const period = computeQuotaPeriod(timezone);
  const limit = Number(process.env.DEFAULT_AI_DAILY_LIMIT) || DEFAULT_AI_DAILY_LIMIT;

  let used = 0;
  try {
    used = await getManagedAiQuotaUsed(serviceSupabase, user.id, period.periodDate);
  } catch {
    // DB read failure — return quota_unavailable status rather than a hard error
    // so the UI can show a "usage temporarily unavailable" state without blocking.
    return NextResponse.json({
      isManagedPath: true,
      limit,
      used: null,
      remaining: null,
      resetAt: period.resetAt.toISOString(),
      timezone: period.timezone,
      timezoneAbbr: period.timezoneAbbr,
      isUtcFallback: period.isUtcFallback,
      resetDescription: formatResetTime(period.resetAt, period.timezone, period.timezoneAbbr),
      periodDate: period.periodDate,
      isExhausted: false, // conservative: don't block on read failure
      isNearLimit: false,
    } satisfies QuotaStatusResponse);
  }

  const remaining = Math.max(0, limit - used);
  const isExhausted = used >= limit;
  const isNearLimit = !isExhausted && used / limit >= NEAR_LIMIT_THRESHOLD;

  return NextResponse.json({
    isManagedPath: true,
    limit,
    used,
    remaining,
    resetAt: period.resetAt.toISOString(),
    timezone: period.timezone,
    timezoneAbbr: period.timezoneAbbr,
    isUtcFallback: period.isUtcFallback,
    resetDescription: formatResetTime(period.resetAt, period.timezone, period.timezoneAbbr),
    periodDate: period.periodDate,
    isExhausted,
    isNearLimit,
  } satisfies QuotaStatusResponse);
}
