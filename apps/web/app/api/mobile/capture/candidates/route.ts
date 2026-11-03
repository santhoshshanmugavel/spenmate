/**
 * GET  /api/mobile/capture/candidates — list pending capture candidates.
 * PATCH /api/mobile/capture/candidates — review action: accept | dismiss | edit.
 *
 * Authentication: Bearer token (Supabase access token from mobile app).
 */

import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
  listCaptureCandidatesQuery,
  editCaptureCandidate,
  dismissCaptureCandidate,
  acceptCaptureCandidate,
  checkRateLimit,
  RATE_LIMITS,
} from "@spencare/domain-application";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";

async function resolveUser(request: Request) {
  const auth = request.headers.get("authorization");
  if (!auth?.toLowerCase().startsWith("bearer ")) return null;
  const token = auth.slice(7).trim();
  if (!token) return null;

  const anonClient = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  );
  const { data, error } = await anonClient.auth.getUser(token);
  if (error || !data.user) return null;

  const userClient = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { autoRefreshToken: false, persistSession: false },
    },
  );

  const svc = createServiceRoleSupabaseClient();
  if (!await checkRateLimit(svc, `mobile_data:${data.user.id}`, RATE_LIMITS.MOBILE_DATA).catch(() => true))
    return "rate_limited" as const;
  return {
    userId: data.user.id,
    email: data.user.email ?? "",
    supabase: userClient,
    serviceRoleSupabase: svc,
  };
}

/** GET /api/mobile/capture/candidates?status=pending */
export async function GET(request: Request): Promise<Response> {
  const ctx = await resolveUser(request);
  if (ctx === "rate_limited") return Response.json({ error: "Too many requests. Try again later." }, { status: 429 });
  if (!ctx) return Response.json({ error: "Unauthorized." }, { status: 401 });

  const url = new URL(request.url);
  const status = url.searchParams.get("status") ?? "pending";
  const validStatuses = ["pending", "edited", "accepted", "rejected"];
  if (!validStatuses.includes(status)) {
    return Response.json({ error: "Invalid status." }, { status: 400 });
  }

  const candidates = await listCaptureCandidatesQuery(
    ctx,
    status as "pending" | "edited" | "accepted" | "rejected",
  );

  return Response.json({ candidates });
}

const patchSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("accept"),
    candidate_id: z.string().uuid(),
  }),
  z.object({
    action: z.literal("dismiss"),
    candidate_id: z.string().uuid(),
  }),
  z.object({
    action: z.literal("edit"),
    candidate_id: z.string().uuid(),
    direction: z.enum(["income", "expense"]).optional(),
    amount_minor: z.number().int().positive().optional(),
    occurred_at: z.string().optional(),
    merchant: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    account_id: z.string().uuid().nullable().optional(),
    category_id: z.string().uuid().nullable().optional(),
  }),
]);

/** PATCH /api/mobile/capture/candidates — review action */
export async function PATCH(request: Request): Promise<Response> {
  const ctx = await resolveUser(request);
  if (ctx === "rate_limited") return Response.json({ error: "Too many requests. Try again later." }, { status: 429 });
  if (!ctx) return Response.json({ error: "Unauthorized." }, { status: 401 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON." }, { status: 400 });
  }

  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json({ error: parsed.error.issues[0]?.message ?? "Invalid input." }, { status: 400 });
  }

  const { action, candidate_id } = parsed.data;

  if (action === "dismiss") {
    const result = await dismissCaptureCandidate(ctx, candidate_id);
    if (!result.ok) {
      const status = result.error.code === "not_found" ? 404 : 422;
      return Response.json({ error: result.error.message }, { status });
    }
    return new Response(null, { status: 204 });
  }

  if (action === "edit") {
    const { direction, amount_minor, occurred_at, merchant, description, account_id, category_id } = parsed.data;
    const result = await editCaptureCandidate(ctx, candidate_id, {
      direction,
      amountMinor: amount_minor,
      occurredAt: occurred_at,
      merchant,
      description,
      accountId: account_id,
      categoryId: category_id,
    });
    if (!result.ok) {
      const status = result.error.code === "not_found" ? 404 : 422;
      return Response.json({ error: result.error.message }, { status });
    }
    return Response.json({ candidate: result.value });
  }

  // action === "accept"
  const result = await acceptCaptureCandidate(ctx, candidate_id);
  if (!result.ok) {
    const status = result.error.code === "not_found" ? 404 : 422;
    return Response.json({ error: result.error.message }, { status });
  }
  return Response.json({ ok: true, transaction: result.value });
}
