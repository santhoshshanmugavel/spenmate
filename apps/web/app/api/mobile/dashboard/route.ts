import { createClient } from "@supabase/supabase-js";
import {
  getDashboardSummary,
  requireCreditCardAccounting,
  getCashFlowTrend,
  getCashFlowByCategory,
  listCategories,
  checkRateLimit,
  RATE_LIMITS,
} from "@spencare/domain-application";
import { lastDayOfMonth } from "@spencare/domain-core";
import { getProfile } from "@spencare/domain-infra";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";

/** Recursively zero out all monetary fields in `obj` when privacy mode is active. */
function maskPrivacyAmounts<T>(obj: T): T {
  if (typeof obj !== "object" || obj === null) return obj;
  if (Array.isArray(obj)) return obj.map(maskPrivacyAmounts) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (k === "minorUnits" || k.endsWith("_minor") || k.endsWith("Minor")) {
      out[k] = 0;
    } else {
      out[k] = maskPrivacyAmounts(v);
    }
  }
  return out as T;
}

function currentMonthStart(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
}

function extractBearerToken(request: Request): string | null {
  const authHeader = request.headers.get("authorization");
  if (!authHeader?.toLowerCase().startsWith("bearer ")) return null;
  return authHeader.slice(7).trim() || null;
}

export async function GET(request: Request): Promise<Response> {
  const accessToken = extractBearerToken(request);
  if (!accessToken) {
    return Response.json({ error: "Missing authorization header." }, { status: 401 });
  }

  // Validate the token and get the user identity.
  const anonClient = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  );
  const { data: userData, error: userError } = await anonClient.auth.getUser(accessToken);
  if (userError || !userData.user) {
    return Response.json({ error: "Invalid or expired session." }, { status: 401 });
  }

  const userId = userData.user.id;
  const email = userData.user.email ?? "";

  // User-scoped client: all queries run under this user's RLS context.
  const userClient = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      global: { headers: { Authorization: `Bearer ${accessToken}` } },
      auth: { autoRefreshToken: false, persistSession: false },
    },
  );

  const serviceClient = createServiceRoleSupabaseClient();

  if (!await checkRateLimit(serviceClient, `mobile_data:${userId}`, RATE_LIMITS.MOBILE_DATA).catch(() => true))
    return Response.json({ error: "Too many requests. Try again later." }, { status: 429 });

  const ctx = { userId, email, supabase: userClient, serviceRoleSupabase: serviceClient };

  try {
    const periodStart = currentMonthStart();
    const periodEnd = lastDayOfMonth(periodStart);

    const [summary, profile, cashFlowTrend, topCategories, categories] = await Promise.all([
      getDashboardSummary(ctx),
      getProfile(userClient, userId),
      getCashFlowTrend(ctx, 6, periodStart),
      getCashFlowByCategory(ctx, { periodStart, periodEnd }, "expense"),
      listCategories(ctx),
    ]);

    const currency = profile?.preferred_currency ?? "INR";
    const categoryNameMap = new Map(categories.map((c) => [c.id, c.name]));
    const privacyMode = profile?.privacy_mode_enabled ?? false;

    return Response.json({
      safeToSpend: privacyMode ? maskPrivacyAmounts(summary.safeToSpend) : summary.safeToSpend,
      accounts: summary.accounts.map((a) => {
        const accounting = a.type === "credit_card"
          ? requireCreditCardAccounting(a)
          : {
              cardDebtMinor: 0,
              issuerCreditBalanceMinor: 0,
              cashAdvancePoolMinor: 0,
              availableCreditMinor: 0,
              utilizationPercent: 0,
            };
        return {
          id: a.id,
          name: a.name,
          type: a.type,
          currency: a.currency,
          balance_minor: privacyMode ? 0 : a.balance_minor,
          market_value_minor: privacyMode ? 0 : (a.market_value_minor ?? null),
          credit_limit_minor: privacyMode ? 0 : (a.credit_limit_minor ?? null),
          card_debt_minor: privacyMode ? 0 : accounting.cardDebtMinor,
          issuer_credit_balance_minor: privacyMode ? 0 : accounting.issuerCreditBalanceMinor,
          cash_advance_pool_minor: privacyMode ? 0 : accounting.cashAdvancePoolMinor,
          available_credit_minor: privacyMode ? 0 : accounting.availableCreditMinor,
          utilization_percent: privacyMode ? 0 : accounting.utilizationPercent,
          is_archived: a.is_archived,
        };
      }),
      creditMetrics: privacyMode
        ? {
            totalLimitMinor: 0,
            totalOutstandingMinor: 0,
            utilizationPercent: 0,
          }
        : {
            totalLimitMinor: summary.creditMetrics.totalLimitMinor,
            totalOutstandingMinor: summary.creditMetrics.totalOutstandingMinor,
            utilizationPercent: summary.creditMetrics.utilizationPercent,
          },
      goals: privacyMode
        ? summary.goals.map((g) => ({ ...g, savedAmountMinor: 0, targetAmountMinor: 0 }))
        : summary.goals,
      upcomingBills: summary.upcomingBills.map((b) => ({
        id: b.id,
        expected_date: b.expected_date,
        expected_amount_minor: privacyMode ? 0 : b.expected_amount_minor,
        status: b.status,
        definition: {
          name: b.bill_definitions?.merchant_pattern || "Unknown bill",
          currency,
        },
      })),
      cashFlow: privacyMode
        ? { incomeMinor: 0, expenseMinor: 0, netMinor: 0 }
        : summary.cashFlow,
      netWorth: privacyMode ? maskPrivacyAmounts(summary.netWorth) : summary.netWorth,
      cashFlowTrend: cashFlowTrend.map((p) => ({
        periodStart: p.periodStart,
        incomeMinor: privacyMode ? 0 : p.totals.incomeMinor,
        expenseMinor: privacyMode ? 0 : p.totals.expenseMinor,
        netMinor: privacyMode ? 0 : p.totals.netMinor,
      })),
      topCategories: topCategories.slice(0, 5).map((c) => ({
        categoryId: c.categoryId,
        categoryName: c.categoryId ? (categoryNameMap.get(c.categoryId) ?? "Uncategorized") : "Uncategorized",
        amountMinor: privacyMode ? 0 : c.amountMinor,
        percent: privacyMode ? 0 : c.percent,
      })),
      privacyMode,
      preferredCurrency: currency,
    });
  } catch {
    return Response.json({ error: "Failed to load dashboard data." }, { status: 500 });
  }
}
