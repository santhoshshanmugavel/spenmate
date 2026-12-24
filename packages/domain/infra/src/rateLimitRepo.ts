import type { TypedSupabaseClient } from "./supabaseClients.js";

/**
 * Rate limiting (Phase 21 §12). Calls the `check_and_increment_rate_limit`
 * SECURITY DEFINER RPC (migration 20260906000001_rate_limiting.sql) --
 * see that migration for why a Postgres counter table, not an in-memory
 * limiter or a new third-party dependency, is the correct
 * "infrastructure-native" choice for a serverless-style deployment
 * target.
 *
 * SECURITY: the RPC accepts a caller-chosen bucket name, so it is granted to
 * `service_role` ONLY (migration 20261222000010). Always pass a service-role
 * client and build the bucket from a server-verified identity (session user id,
 * IP, normalized email) -- never from client input. An anon/authenticated client
 * is denied by the database.
 */
export async function checkAndIncrementRateLimit(
  client: TypedSupabaseClient,
  bucketKey: string,
  maxAttempts: number,
  windowSeconds: number,
): Promise<boolean> {
  const { data, error } = await client.rpc("check_and_increment_rate_limit", {
    p_bucket_key: bucketKey,
    p_max_attempts: maxAttempts,
    p_window_seconds: windowSeconds,
  });
  if (error) throw error;
  return data as boolean;
}
