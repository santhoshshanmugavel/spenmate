import { createClient } from "@supabase/supabase-js";
import {
  listBudgetsWithUsage,
  listCategories,
  createBudget,
  updateBudget,
  deleteBudget,
  checkRateLimit,
  RATE_LIMITS,
} from "@spencare/domain-application";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";
import { z } from "zod";

/** GET /api/mobile/budgets
 *  Query params: period_start (YYYY-MM-01 — default: first of current month)
 */

function extractBearerToken(request: Request): string | null {
  const auth = request.headers.get("authorization");
  if (!auth?.toLowerCase().startsWith("bearer ")) return null;
  return auth.slice(7).trim() || null;
}

async function resolveUser(request: Request) {
  const accessToken = extractBearerToken(request);
  if (!accessToken) return null;

  const anonClient = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  );
  const { data, error } = await anonClient.auth.getUser(accessToken);
  if (error || !data.user) return null;

  const userClient = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      global: { headers: { Authorization: `Bearer ${accessToken}` } },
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

type BudgetPrivacyState = "enabled" | "disabled" | "unknown";

async function readBudgetPrivacyState(
  loadProfile: () => PromiseLike<unknown>,
): Promise<BudgetPrivacyState> {
  try {
    const result = await loadProfile() as { data?: unknown; error?: unknown };
    if (
      result.error !== null && result.error !== undefined ||
      !result.data ||
      typeof result.data !== "object" ||
      !("privacy_mode_enabled" in result.data)
    ) {
      return "unknown";
    }
    const privacyModeEnabled = (result.data as Record<string, unknown>).privacy_mode_enabled;
    if (typeof privacyModeEnabled !== "boolean") return "unknown";
    return privacyModeEnabled ? "enabled" : "disabled";
  } catch {
    return "unknown";
  }
}

function currentMonthStart(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
}

/** GET /api/mobile/budgets — list budgets with usage for a period */
export async function GET(request: Request): Promise<Response> {
  const ctx = await resolveUser(request);
  if (ctx === "rate_limited") return Response.json({ error: "Too many requests. Try again later." }, { status: 429 });
  if (!ctx) return Response.json({ error: "Unauthorized." }, { status: 401 });

  const url = new URL(request.url);
  const periodStart = url.searchParams.get("period_start") ?? currentMonthStart();

  if (!/^\d{4}-\d{2}-01$/.test(periodStart)) {
    return Response.json({ error: "period_start must be YYYY-MM-01." }, { status: 400 });
  }

  try {
    const [budgets, categories, privacyState] = await Promise.all([
      listBudgetsWithUsage(ctx, periodStart),
      listCategories(ctx),
      readBudgetPrivacyState(
        () => ctx.supabase.from("profiles").select("privacy_mode_enabled").eq("user_id", ctx.userId).maybeSingle(),
      ),
    ]);
    const amountsMasked = privacyState !== "disabled";
    const categoryMap = new Map(categories.map((c) => [c.id, c.name]));
    const enriched = budgets.map((b) => ({
      ...b,
      limitMinor: amountsMasked ? 0 : b.limitMinor,
      spentMinor: amountsMasked ? 0 : b.spentMinor,
      remainingMinor: amountsMasked ? 0 : b.remainingMinor,
      percentUsed: amountsMasked ? 0 : b.percentUsed,
      status: amountsMasked ? "under" : b.status,
      actualSpendMinor: amountsMasked ? 0 : (b.actualSpendMinor ?? 0),
      categoryName: categoryMap.get(b.categoryId) ?? b.categoryId,
    }));
    return Response.json({ budgets: enriched, privacyState, amountsMasked });
  } catch {
    return Response.json({ error: "Failed to load budgets." }, { status: 500 });
  }
}

/** POST /api/mobile/budgets — create a budget */
const createBodySchema = z.object({
  category_id: z.string().uuid(),
  amount_minor: z.number().int().nonnegative(),
  period_start: z
    .string()
    .refine((v) => /^\d{4}-\d{2}-01$/.test(v), "period_start must be YYYY-MM-01."),
  apply_to_upcoming: z.boolean().optional(),
});

export async function POST(request: Request): Promise<Response> {
  const ctx = await resolveUser(request);
  if (ctx === "rate_limited") return Response.json({ error: "Too many requests. Try again later." }, { status: 429 });
  if (!ctx) return Response.json({ error: "Unauthorized." }, { status: 401 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON." }, { status: 400 });
  }

  const raw = createBodySchema.safeParse(body);
  if (!raw.success) {
    return Response.json({ error: raw.error.issues[0]?.message ?? "Invalid input." }, { status: 400 });
  }

  const result = await createBudget.execute(ctx, {
    categoryId: raw.data.category_id,
    amountMinor: raw.data.amount_minor,
    periodStart: raw.data.period_start,
    applyToUpcoming: raw.data.apply_to_upcoming,
  });

  if (!result.ok) {
    const status = result.error.code === "validation_error" ? 400 : 422;
    return Response.json({ error: result.error.message }, { status });
  }

  const privacyState = await readBudgetPrivacyState(
    () => ctx.supabase.from("profiles").select("privacy_mode_enabled").eq("user_id", ctx.userId).maybeSingle(),
  );
  const amountsMasked = privacyState !== "disabled";
  return Response.json({
    budget: amountsMasked ? { ...result.value, amount_minor: 0 } : result.value,
    privacyState,
    amountsMasked,
  }, { status: 201 });
}

/** PATCH /api/mobile/budgets — update a budget's limit */
const updateBodySchema = z.object({
  budget_id: z.string().uuid(),
  amount_minor: z.number().int().nonnegative(),
  apply_to_upcoming: z.boolean().optional(),
});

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

  const raw = updateBodySchema.safeParse(body);
  if (!raw.success) {
    return Response.json({ error: raw.error.issues[0]?.message ?? "Invalid input." }, { status: 400 });
  }

  const result = await updateBudget.execute(ctx, {
    budgetId: raw.data.budget_id,
    amountMinor: raw.data.amount_minor,
    applyToUpcoming: raw.data.apply_to_upcoming,
  });

  if (!result.ok) {
    const status = result.error.code === "not_found" ? 404 : result.error.code === "validation_error" ? 400 : 422;
    return Response.json({ error: result.error.message }, { status });
  }

  const privacyState = await readBudgetPrivacyState(
    () => ctx.supabase.from("profiles").select("privacy_mode_enabled").eq("user_id", ctx.userId).maybeSingle(),
  );
  const amountsMasked = privacyState !== "disabled";
  return Response.json({
    budget: amountsMasked ? { ...result.value, amount_minor: 0 } : result.value,
    privacyState,
    amountsMasked,
  });
}

/** DELETE /api/mobile/budgets — hard-delete a budget */
const deleteBodySchema = z.object({ budget_id: z.string().uuid() });

export async function DELETE(request: Request): Promise<Response> {
  const ctx = await resolveUser(request);
  if (ctx === "rate_limited") return Response.json({ error: "Too many requests. Try again later." }, { status: 429 });
  if (!ctx) return Response.json({ error: "Unauthorized." }, { status: 401 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON." }, { status: 400 });
  }

  const parsed = deleteBodySchema.safeParse(body);
  if (!parsed.success) {
    return Response.json({ error: "Missing or invalid budget_id." }, { status: 400 });
  }

  const result = await deleteBudget.execute(ctx, { budgetId: parsed.data.budget_id });
  if (!result.ok) {
    const status = result.error.code === "not_found" ? 404 : 422;
    return Response.json({ error: result.error.message }, { status });
  }

  return new Response(null, { status: 204 });
}
