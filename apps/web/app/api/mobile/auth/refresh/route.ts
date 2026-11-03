import { createClient } from "@supabase/supabase-js";
import { mobileRefreshSchema } from "@spencare/validation";
import { checkRateLimit, RATE_LIMITS } from "@spencare/domain-application";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";

function clientIpKey(request: Request): string {
  const realIp = request.headers.get("x-real-ip");
  if (realIp?.trim()) return realIp.trim();
  const forwardedFor = request.headers.get("x-forwarded-for");
  return forwardedFor?.split(",").at(-1)?.trim() ?? "unknown-ip";
}

export async function POST(request: Request): Promise<Response> {
  const svc = createServiceRoleSupabaseClient();
  if (!await checkRateLimit(svc, `mobile_refresh:ip:${clientIpKey(request)}`, RATE_LIMITS.LOGIN).catch(() => true))
    return Response.json({ error: "Too many requests. Try again later." }, { status: 429 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON." }, { status: 400 });
  }

  const parsed = mobileRefreshSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json({ error: parsed.error.flatten().fieldErrors }, { status: 400 });
  }
  const { refresh_token } = parsed.data;

  // Use the anon client -- refreshSession goes through Auth, not service-role.
  const anonClient = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  );

  const { data, error } = await anonClient.auth.refreshSession({ refresh_token });

  if (error || !data.session) {
    return Response.json({ error: "Session expired. Sign in again." }, { status: 401 });
  }

  return Response.json({
    access_token: data.session.access_token,
    refresh_token: data.session.refresh_token,
    expires_at: data.session.expires_at,
  });
}
