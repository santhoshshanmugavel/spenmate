import { createClient } from "@supabase/supabase-js";
import { dismissVehicleReminder, checkRateLimit, RATE_LIMITS } from "@spencare/domain-application";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";

function extractBearerToken(request: Request): string | null {
  const auth = request.headers.get("authorization");
  if (!auth?.toLowerCase().startsWith("bearer ")) return null;
  return auth.slice(7).trim() || null;
}

async function resolveUser(request: Request) {
  const accessToken = extractBearerToken(request);
  if (!accessToken) return null;
  const anonClient = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!);
  const { data, error } = await anonClient.auth.getUser(accessToken);
  if (error || !data.user) return null;
  const userClient = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const svc = createServiceRoleSupabaseClient();
  if (!await checkRateLimit(svc, `mobile_data:${data.user.id}`, RATE_LIMITS.MOBILE_DATA).catch(() => true))
    return "rate_limited" as const;
  return { userId: data.user.id, email: data.user.email ?? "", supabase: userClient, serviceRoleSupabase: svc };
}

/** PATCH /api/mobile/vehicles/[id]/reminders/[reminderId] — dismiss a reminder */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string; reminderId: string }> },
): Promise<Response> {
  const ctx = await resolveUser(request);
  if (ctx === "rate_limited") return Response.json({ error: "Too many requests. Try again later." }, { status: 429 });
  if (!ctx) return Response.json({ error: "Unauthorized." }, { status: 401 });
  const { reminderId } = await params;
  const result = await dismissVehicleReminder.execute(ctx, { reminderId });
  if (!result.ok) {
    const status = result.error.code === "not_found" ? 404 : 422;
    return Response.json({ error: result.error.message }, { status });
  }
  return new Response(null, { status: 204 });
}
