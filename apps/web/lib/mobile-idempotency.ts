import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Wraps a mobile API POST handler with idempotency-key deduplication.
 * Client sends X-Idempotency-Key (UUID) on every financial write; if the same
 * key is seen again within 24 h the cached response is returned without
 * re-executing the handler.
 *
 * Uses service-role client for reads/writes so RLS does not block it; the
 * user_id column enforces per-user scoping at the data level.
 *
 * Best-effort: if the cache write fails (e.g. table missing) the original
 * response is still returned. Routes apply this only to financial creates
 * where duplicate execution would create duplicate transactions.
 */
export async function withIdempotency(
  request: Request,
  userId: string,
  serviceRole: SupabaseClient,
  route: string,
  handler: () => Promise<Response>,
): Promise<Response> {
  const key = request.headers.get("X-Idempotency-Key");
  if (!key) return handler();

  try {
    const { data: existing } = await serviceRole
      .from("mobile_idempotency_keys")
      .select("response_status, response_body")
      .eq("user_id", userId)
      .eq("idempotency_key", key)
      .gt("expires_at", new Date().toISOString())
      .maybeSingle();

    if (existing) {
      return Response.json(existing.response_body, {
        status: existing.response_status,
        headers: { "X-Idempotent-Replayed": "true" },
      });
    }
  } catch {
    // Table may not exist yet; fall through to handler
    return handler();
  }

  const response = await handler();

  try {
    const body = await response.clone().json();
    await serviceRole.from("mobile_idempotency_keys").insert({
      user_id: userId,
      idempotency_key: key,
      route,
      response_status: response.status,
      response_body: body,
    });
  } catch {
    // Best-effort cache — response already sent
  }

  return response;
}
