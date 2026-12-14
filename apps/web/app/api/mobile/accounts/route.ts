import { createClient } from "@supabase/supabase-js";
import {
  createAccountSchema,
  updateAccountSchema,
  correctAccountBalanceSchema,
  updateCreditUsedSchema,
  updateInvestmentMarketValueSchema,
} from "@spencare/validation";
import {
  createAccount,
  updateAccount,
  correctAccountBalance,
  updateCreditUsed,
  updateInvestmentMarketValue,
  archiveAccount,
  listAccounts,
  getAccount,
  requireCreditCardAccounting,
  checkRateLimit,
  RATE_LIMITS,
} from "@spencare/domain-application";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";
import { z } from "zod";
import type { AccountRow } from "@spencare/domain-infra";

function toMobileAccount(account: AccountRow) {
  const { credit_used_minor: legacySignedPosition, ...safeAccount } = account;
  void legacySignedPosition;
  const accounting = account.type === "credit_card"
    ? requireCreditCardAccounting(account)
    : {
        cardDebtMinor: 0,
        issuerCreditBalanceMinor: 0,
        cashAdvancePoolMinor: 0,
        availableCreditMinor: 0,
        utilizationPercent: 0,
      };
  return {
    ...safeAccount,
    card_debt_minor: accounting.cardDebtMinor,
    issuer_credit_balance_minor: accounting.issuerCreditBalanceMinor,
    cash_advance_pool_minor: accounting.cashAdvancePoolMinor,
    available_credit_minor: accounting.availableCreditMinor,
    utilization_percent: accounting.utilizationPercent,
  };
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

/** GET /api/mobile/accounts — list non-archived accounts */
export async function GET(request: Request): Promise<Response> {
  const ctx = await resolveUser(request);
  if (ctx === "rate_limited") return Response.json({ error: "Too many requests. Try again later." }, { status: 429 });
  if (!ctx) return Response.json({ error: "Unauthorized." }, { status: 401 });

  const [accounts, profileRow] = await Promise.all([
    listAccounts(ctx, { includeArchived: false }),
    ctx.supabase.from("profiles").select("privacy_mode").eq("id", ctx.userId).maybeSingle(),
  ]);
  const privacyMode = profileRow?.data?.privacy_mode === true;
  const masked = privacyMode
    ? accounts.map((a) => ({
      ...toMobileAccount(a),
      balance_minor: 0,
      credit_limit_minor: a.type === "credit_card" ? 0 : a.credit_limit_minor,
      card_debt_minor: 0,
      issuer_credit_balance_minor: 0,
      cash_advance_pool_minor: 0,
      available_credit_minor: 0,
      utilization_percent: 0,
      market_value_minor: 0,
    }))
    : accounts.map(toMobileAccount);
  return Response.json({ accounts: masked });
}

/** POST /api/mobile/accounts — create a new account */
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

  const parsed = createAccountSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json({ error: parsed.error.flatten().fieldErrors }, { status: 400 });
  }

  const result = await createAccount.execute(ctx, parsed.data);
  if (!result.ok) {
    return Response.json({ error: result.error.message }, { status: 422 });
  }

  const account = await getAccount(ctx, result.value.id);
  if (!account) return Response.json({ error: "Account created but could not be loaded." }, { status: 500 });
  return Response.json({ account: toMobileAccount(account) }, { status: 201 });
}

const updateBodySchema = updateAccountSchema.extend({ accountId: z.string().uuid() });
const correctBalanceBodySchema = correctAccountBalanceSchema;
const updateCreditUsedBodySchema = updateCreditUsedSchema;
const updateMarketValueBodySchema = updateInvestmentMarketValueSchema;

/** PATCH /api/mobile/accounts — update account metadata */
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

  const parsed = updateBodySchema.safeParse(body);
  if (!parsed.success) {
    return Response.json({ error: parsed.error.flatten().fieldErrors }, { status: 400 });
  }

  const result = await updateAccount.execute(ctx, parsed.data);
  if (!result.ok) {
    const status = result.error.code === "not_found" ? 404 : 422;
    return Response.json({ error: result.error.message }, { status });
  }

  const account = await getAccount(ctx, result.value.id);
  if (!account) return Response.json({ error: "Account updated but could not be loaded." }, { status: 500 });
  return Response.json({ account: toMobileAccount(account) });
}

/** PUT /api/mobile/accounts?op=correctBalance — correct bank/cash balance */
/** PUT /api/mobile/accounts?op=updateCreditUsed — correct CC outstanding balance */
/** PUT /api/mobile/accounts?op=updateMarketValue — correct investment market value */
export async function PUT(request: Request): Promise<Response> {
  const ctx = await resolveUser(request);
  if (ctx === "rate_limited") return Response.json({ error: "Too many requests. Try again later." }, { status: 429 });
  if (!ctx) return Response.json({ error: "Unauthorized." }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const op = searchParams.get("op");

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON." }, { status: 400 });
  }

  if (op === "correctBalance") {
    const parsed = correctBalanceBodySchema.safeParse(body);
    if (!parsed.success) return Response.json({ error: parsed.error.flatten().fieldErrors }, { status: 400 });
    const result = await correctAccountBalance.execute(ctx, parsed.data);
    if (!result.ok) {
      const status = result.error.code === "not_found" ? 404 : result.error.code === "account_type_not_eligible" ? 422 : 422;
      return Response.json({ error: result.error.message }, { status });
    }
    const account = await getAccount(ctx, result.value.id);
    return Response.json({ account: account ? toMobileAccount(account) : result.value });
  }

  if (op === "updateCreditUsed") {
    const parsed = updateCreditUsedBodySchema.safeParse(body);
    if (!parsed.success) return Response.json({ error: parsed.error.flatten().fieldErrors }, { status: 400 });
    const result = await updateCreditUsed.execute(ctx, parsed.data);
    if (!result.ok) return Response.json({ error: result.error.message }, { status: 422 });
    const account = await getAccount(ctx, result.value.id);
    return Response.json({ account: account ? toMobileAccount(account) : result.value });
  }

  if (op === "updateMarketValue") {
    const parsed = updateMarketValueBodySchema.safeParse(body);
    if (!parsed.success) return Response.json({ error: parsed.error.flatten().fieldErrors }, { status: 400 });
    const result = await updateInvestmentMarketValue.execute(ctx, parsed.data);
    if (!result.ok) return Response.json({ error: result.error.message }, { status: 422 });
    const account = await getAccount(ctx, result.value.id);
    return Response.json({ account: account ? toMobileAccount(account) : result.value });
  }

  return Response.json({ error: "Unknown operation. Use ?op=correctBalance, ?op=updateCreditUsed, or ?op=updateMarketValue." }, { status: 400 });
}

const archiveBodySchema = z.object({ accountId: z.string().uuid() });

/** DELETE /api/mobile/accounts — archive an account */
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

  const parsed = archiveBodySchema.safeParse(body);
  if (!parsed.success) {
    return Response.json({ error: parsed.error.flatten().fieldErrors }, { status: 400 });
  }

  const result = await archiveAccount.execute(ctx, { accountId: parsed.data.accountId });
  if (!result.ok) {
    const status = result.error.code === "not_found" ? 404 : 422;
    return Response.json({ error: result.error.message }, { status });
  }

  return Response.json({ account: result.value });
}
