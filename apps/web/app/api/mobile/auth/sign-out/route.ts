import { createClient } from "@supabase/supabase-js";
import { checkRateLimit, RATE_LIMITS } from "@spencare/domain-application";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";

export async function POST(request: Request): Promise<Response> {
  const authHeader = request.headers.get("authorization");
  const accessToken = authHeader?.toLowerCase().startsWith("bearer ")
    ? authHeader.slice(7).trim()
    : null;

  if (!accessToken) {
    return Response.json({ error: "Missing authorization header." }, { status: 401 });
  }

  // Validate the token before touching any admin API.
  const anonClient = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  );
  const { data: userData, error: userError } = await anonClient.auth.getUser(accessToken);
  if (userError || !userData.user) {
    // Token already invalid — client should clear local state; return success.
    return Response.json({ success: true });
  }

  const serviceClient = createServiceRoleSupabaseClient();
  if (!await checkRateLimit(serviceClient, `mobile_signout:${userData.user.id}`, RATE_LIMITS.MOBILE_DATA).catch(() => true))
    return Response.json({ error: "Too many requests. Try again later." }, { status: 429 });

  // admin.signOut(jwt, scope) properly invalidates the session on the Auth server.
  // scope:"local" revokes this specific session (identified by the access token)
  // without affecting the user's other devices.
  await serviceClient.auth.admin.signOut(accessToken, "local");

  return Response.json({ success: true });
}
