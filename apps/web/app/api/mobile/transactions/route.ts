import { createClient } from "@supabase/supabase-js";
import {
  listTransactions,
  getTransaction,
  getTransactionItems,
  listTransactionItemSummaries,
  listCategories,
  createTransaction,
  createItemizedTransaction,
  updateTransaction,
  updateItemizedTransaction,
  recordItemRefund,
  deleteTransaction,
  checkRateLimit,
  RATE_LIMITS,
} from "@spencare/domain-application";
import { updateTransactionSchema } from "@spencare/validation";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";
import { withIdempotency } from "@/lib/mobile-idempotency";
import { z } from "zod";

/**
 * Validates a YYYY-MM-DD string is both well-formed and a real calendar date.
 * JavaScript's Date constructor silently rolls impossible dates (e.g. 2026-02-30 →
 * Mar 2), so we verify that the ISO output of the parsed date starts with the
 * original input string — if it doesn't, the date was rolled over and is invalid.
 */
function isValidCalendarDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + "T00:00:00Z");
  if (isNaN(d.getTime())) return false;
  return d.toISOString().startsWith(s);
}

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

/** GET /api/mobile/transactions
 *  Query params: limit (default 50, max 200), account_id, from (YYYY-MM-DD), to (YYYY-MM-DD)
 */
export async function GET(request: Request): Promise<Response> {
  const ctx = await resolveUser(request);
  if (ctx === "rate_limited") return Response.json({ error: "Too many requests. Try again later." }, { status: 429 });
  if (!ctx) return Response.json({ error: "Unauthorized." }, { status: 401 });

  const url = new URL(request.url);
  const rawLimit = parseInt(url.searchParams.get("limit") ?? "50", 10);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 200) : 50;
  const accountId = url.searchParams.get("account_id") ?? undefined;
  const categoryId = url.searchParams.get("category_id") ?? undefined;
  const occurredFrom = url.searchParams.get("from") ?? undefined;
  const occurredTo = url.searchParams.get("to") ?? undefined;
  const transactionId = url.searchParams.get("transaction_id");

  if (transactionId) {
    if (!z.string().uuid().safeParse(transactionId).success) {
      return Response.json({ error: "Invalid transaction_id." }, { status: 400 });
    }
    try {
      const [transaction, categories, profileRow] = await Promise.all([
        getTransaction(ctx, transactionId),
        listCategories(ctx),
        ctx.supabase.from("profiles").select("privacy_mode_enabled").eq("user_id", ctx.userId).maybeSingle(),
      ]);
      if (!transaction) return Response.json({ error: "Transaction not found." }, { status: 404 });
      const items = transaction.is_itemized ? await getTransactionItems(ctx, transaction.id) : [];
      // If the preference cannot be read, never disclose financial figures.
      const privacyMode = profileRow.error != null || profileRow.data?.privacy_mode_enabled !== false;
      const categoryMap = new Map(categories.map((category) => [category.id, category.name]));
      return Response.json({
        transaction: {
          id: transaction.id,
          account_id: transaction.account_id,
          type: transaction.type,
          amount_minor: privacyMode ? 0 : transaction.amount_minor,
          currency: transaction.currency,
          category_id: transaction.category_id,
          category_name: transaction.category_id ? categoryMap.get(transaction.category_id) ?? null : null,
          item_name: transaction.item_name,
          merchant: transaction.merchant,
          description: transaction.description,
          occurred_at: transaction.occurred_at,
          status: transaction.status,
          transfer_pair_id: transaction.transfer_pair_id,
          goal_id: transaction.goal_id,
          is_itemized: Boolean(transaction.is_itemized),
          refund_of_item_id: transaction.refund_of_item_id ?? null,
          refund_event_id: transaction.refund_event_id ?? null,
          refund_status: transaction.refund_status ?? null,
          items: items.map((item) => ({
            id: item.id,
            item_name: item.item_name,
            brand: item.brand,
            amount_minor: privacyMode ? 0 : item.amount_minor,
            refunded_minor: privacyMode ? 0 : item.refunded_minor,
            category_id: item.category_id,
            category_name: categoryMap.get(item.category_id) ?? null,
            refunds: item.refunds.map((refund) => ({
              id: refund.id,
              amount_minor: privacyMode ? 0 : refund.amount_minor,
              occurred_at: refund.occurred_at,
            })),
          })),
        },
      });
    } catch {
      return Response.json({ error: "Failed to load transaction details." }, { status: 500 });
    }
  }

  if (occurredFrom !== undefined && !isValidCalendarDate(occurredFrom)) {
    return Response.json({ error: "Invalid 'from' date. Expected YYYY-MM-DD." }, { status: 400 });
  }
  if (occurredTo !== undefined && !isValidCalendarDate(occurredTo)) {
    return Response.json({ error: "Invalid 'to' date. Expected YYYY-MM-DD." }, { status: 400 });
  }
  if (occurredFrom !== undefined && occurredTo !== undefined && occurredFrom > occurredTo) {
    return Response.json({ error: "'from' date must not be later than 'to' date." }, { status: 400 });
  }

  try {
    const [rows, categories, profileRow] = await Promise.all([
      listTransactions(ctx, { limit, accountId, categoryId, occurredFrom, occurredTo }),
      listCategories(ctx),
      ctx.supabase.from("profiles").select("privacy_mode_enabled").eq("user_id", ctx.userId).maybeSingle(),
    ]);

    const privacyMode = profileRow.error != null || profileRow.data?.privacy_mode_enabled !== false;
    const categoryMap = new Map(categories.map((c) => [c.id, c.name]));
    const itemSummaries = await listTransactionItemSummaries(ctx, rows.map((row) => row.id));
    const itemSummaryById = new Map(itemSummaries.map((summary) => [summary.transaction_id, summary]));

    const transactions = rows.map((t) => ({
      id: t.id,
      account_id: t.account_id,
      type: t.type,
      amount_minor: privacyMode ? 0 : t.amount_minor,
      currency: t.currency,
      category_id: t.category_id,
      category_name: t.category_id ? (categoryMap.get(t.category_id) ?? null) : null,
      item_name: t.item_name,
      merchant: t.merchant,
      description: t.description,
      occurred_at: t.occurred_at,
      status: t.status,
      transfer_pair_id: t.transfer_pair_id,
      goal_id: t.goal_id,
      is_itemized: Boolean(t.is_itemized),
      refund_of_item_id: t.refund_of_item_id ?? null,
      refund_event_id: t.refund_event_id ?? null,
      refund_status: t.refund_status ?? null,
      item_count: itemSummaryById.get(t.id)?.item_count ?? 0,
      item_category_ids: itemSummaryById.get(t.id)?.category_ids ?? [],
      item_category_names: (itemSummaryById.get(t.id)?.category_ids ?? []).map((id) => categoryMap.get(id) ?? "Category"),
    }));

    return Response.json({ transactions });
  } catch {
    return Response.json({ error: "Failed to load transactions." }, { status: 500 });
  }
}

/** POST /api/mobile/transactions
 *  Body (snake_case): kind, account_id, category_id, amount_minor, merchant?, item_name?,
 *                     description?, occurred_at
 *  Expense and income only; transfers use the dedicated transfer flow.
 */
export async function POST(request: Request): Promise<Response> {
  const ctx = await resolveUser(request);
  if (ctx === "rate_limited") return Response.json({ error: "Too many requests. Try again later." }, { status: 429 });
  if (!ctx) return Response.json({ error: "Unauthorized." }, { status: 401 });

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON." }, { status: 400 });
  }

  const kind = body.kind;
  if (kind === "refund") {
    return withIdempotency(request, ctx.userId, ctx.serviceRoleSupabase, "POST /api/mobile/transactions/refund", async () => {
      const result = await recordItemRefund.execute(ctx, {
        transactionId: typeof body.transaction_id === "string" ? body.transaction_id : "",
        itemId: typeof body.item_id === "string" ? body.item_id : "",
        accountId: typeof body.account_id === "string" ? body.account_id : "",
        amountMinor: typeof body.amount_minor === "number" ? body.amount_minor : 0,
        occurredAt: typeof body.occurred_at === "string" ? body.occurred_at : "",
        description: typeof body.description === "string" ? body.description : undefined,
      });
      if (!result.ok) {
        const status = result.error.code === "validation_error" ? 400 : 422;
        return Response.json({ error: result.error.message }, { status });
      }
      return Response.json({ transaction: { id: result.value.id, amount_minor: result.value.amount_minor } }, { status: 201 });
    });
  }
  if (kind !== "expense" && kind !== "income") {
    return Response.json({ error: "kind must be 'expense' or 'income'." }, { status: 400 });
  }

  return withIdempotency(request, ctx.userId, ctx.serviceRoleSupabase, "POST /api/mobile/transactions", async () => {
    const input = {
      kind: kind as "expense" | "income",
      accountId: typeof body.account_id === "string" ? body.account_id : "",
      categoryId: typeof body.category_id === "string" ? body.category_id : "",
      amountMinor: typeof body.amount_minor === "number" ? body.amount_minor : 0,
      itemName: typeof body.item_name === "string" ? body.item_name : undefined,
      merchant: typeof body.merchant === "string" ? body.merchant : undefined,
      description: typeof body.description === "string" ? body.description : undefined,
      occurredAt: typeof body.occurred_at === "string" ? body.occurred_at : "",
    };

    const rawItems = Array.isArray(body.items) ? body.items : null;
    if (rawItems && kind !== "expense") {
      return Response.json({ error: "Only expenses can contain purchase items." }, { status: 400 });
    }
    const result = rawItems
      ? await createItemizedTransaction.execute(ctx, {
          ...input,
          kind: "expense",
          items: rawItems.map((value) => {
            const item = value as Record<string, unknown>;
            return {
              name: typeof item.name === "string" ? item.name : "",
              brand: typeof item.brand === "string" ? item.brand : undefined,
              amountMinor: typeof item.amount_minor === "number" ? item.amount_minor : 0,
              categoryId: typeof item.category_id === "string" ? item.category_id : "",
            };
          }),
        })
      : await createTransaction.execute(ctx, input);
    if (!result.ok) {
      const status = result.error.code === "validation_error" ? 400 : 422;
      return Response.json({ error: result.error.message }, { status });
    }

    const t = result.value;
    return Response.json(
      {
        transaction: {
          id: t.id,
          account_id: t.account_id,
          type: t.type,
          amount_minor: t.amount_minor,
          currency: t.currency,
          category_id: t.category_id,
          item_name: t.item_name,
          merchant: t.merchant,
          description: t.description,
          occurred_at: t.occurred_at,
          status: t.status,
          transfer_pair_id: t.transfer_pair_id,
          goal_id: t.goal_id,
          is_itemized: Boolean(t.is_itemized),
          item_count: rawItems?.length ?? 0,
        },
      },
      { status: 201 },
    );
  });
}

/** PATCH /api/mobile/transactions — update an income or expense transaction.
 *  Body (snake_case): transaction_id (uuid), account_id, category_id, amount_minor,
 *                     merchant?, item_name?, description?, occurred_at
 *  Transfers are not editable via this endpoint.
 */
const updateBodySchema = updateTransactionSchema.extend({
  transaction_id: z.string().uuid(),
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

  // Map snake_case fields from body to camelCase for schema validation
  const raw = body as Record<string, unknown>;
  if (Array.isArray(raw.items)) {
    const itemizedResult = await updateItemizedTransaction.execute(ctx, {
      transactionId: typeof raw.transaction_id === "string" ? raw.transaction_id : "",
      accountId: typeof raw.account_id === "string" ? raw.account_id : "",
      amountMinor: typeof raw.amount_minor === "number" ? raw.amount_minor : 0,
      itemName: typeof raw.item_name === "string" ? raw.item_name : undefined,
      merchant: typeof raw.merchant === "string" ? raw.merchant : undefined,
      description: typeof raw.description === "string" ? raw.description : undefined,
      occurredAt: typeof raw.occurred_at === "string" ? raw.occurred_at : "",
      items: raw.items.map((value) => {
        const item = value as Record<string, unknown>;
        return {
          id: typeof item.id === "string" ? item.id : undefined,
          name: typeof item.name === "string" ? item.name : "",
          brand: typeof item.brand === "string" ? item.brand : undefined,
          amountMinor: typeof item.amount_minor === "number" ? item.amount_minor : 0,
          categoryId: typeof item.category_id === "string" ? item.category_id : "",
        };
      }),
    });
    if (!itemizedResult.ok) {
      const status = itemizedResult.error.code === "not_found" ? 404 : 422;
      return Response.json({ error: itemizedResult.error.message }, { status });
    }
    const t = itemizedResult.value;
    return Response.json({
      transaction: {
        id: t.id,
        account_id: t.account_id,
        type: t.type,
        amount_minor: t.amount_minor,
        currency: t.currency,
        category_id: t.category_id,
        item_name: t.item_name,
        merchant: t.merchant,
        description: t.description,
        occurred_at: t.occurred_at,
        status: t.status,
        is_itemized: Boolean(t.is_itemized),
        item_count: raw.items.length,
      },
    });
  }
  const toValidate = {
    transaction_id: raw.transaction_id,
    accountId: raw.account_id,
    categoryId: raw.category_id,
    amountMinor: raw.amount_minor,
    itemName: raw.item_name,
    merchant: raw.merchant,
    description: raw.description,
    occurredAt: raw.occurred_at,
  };

  const parsed = updateBodySchema.safeParse(toValidate);
  if (!parsed.success) {
    return Response.json({ error: parsed.error.issues[0]?.message ?? "Invalid input." }, { status: 400 });
  }

  const { transaction_id, ...updateFields } = parsed.data;
  const result = await updateTransaction.execute(ctx, { transactionId: transaction_id, ...updateFields });
  if (!result.ok) {
    const status = result.error.code === "not_found" ? 404 : 422;
    return Response.json({ error: result.error.message }, { status });
  }

  const t = result.value;
  return Response.json({
    transaction: {
      id: t.id,
      account_id: t.account_id,
      type: t.type,
      amount_minor: t.amount_minor,
      currency: t.currency,
      category_id: t.category_id,
      item_name: t.item_name,
      merchant: t.merchant,
      description: t.description,
      occurred_at: t.occurred_at,
      status: t.status,
      transfer_pair_id: t.transfer_pair_id,
      goal_id: t.goal_id,
    },
  });
}

/** DELETE /api/mobile/transactions — soft-delete a transaction.
 *  Body: { transaction_id: uuid }
 */
const deleteBodySchema = z.object({ transaction_id: z.string().uuid() });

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
    return Response.json({ error: parsed.error.issues[0]?.message ?? "Invalid input." }, { status: 400 });
  }

  const result = await deleteTransaction.execute(ctx, { transactionId: parsed.data.transaction_id });
  if (!result.ok) {
    const status = result.error.code === "not_found" ? 404 : 422;
    return Response.json({ error: result.error.message }, { status });
  }

  return new Response(null, { status: 204 });
}
