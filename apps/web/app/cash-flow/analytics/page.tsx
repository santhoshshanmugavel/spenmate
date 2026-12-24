import {
  getCashFlowTrend,
  getCashFlowByCategory,
  compareCashFlowPeriods,
  listBudgetsWithUsage,
  getNetWorth,
  getProfile,
  listCategories,
  getProfileForDisplay,
  type AuthContext,
} from "@spencare/domain-application";
import { lastDayOfMonth } from "@spencare/domain-core";
import { AppShell } from "@/components/spencare/app-shell";
import { NavigationRail } from "@/components/spencare/navigation-rail";
import { PRIMARY_NAV_ITEMS } from "@/lib/nav-items";
import { PrivacyModeToggle } from "@/components/spencare/privacy-mode-toggle";
import { NotificationBell } from "@/components/spencare/notification-bell";
import { CashFlowTabs } from "@/components/spencare/cash-flow-tabs";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";
import type { CategorySlicePlain } from "@/components/spencare/category-spending-chart";
import type { CashFlowTrendPointPlain } from "@/components/spencare/cash-flow-trend-chart";
import { AnalyticsDashboard, type BudgetSummaryItem } from "./analytics-dashboard";

const VALID_RANGES = ["3", "6", "12"] as const;
type TrendRange = (typeof VALID_RANGES)[number];

export default async function AnalyticsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string>>;
}) {
  const params = await searchParams;
  const range: TrendRange = (VALID_RANGES.includes(params.range as TrendRange)
    ? params.range
    : "6") as TrendRange;
  const months = Number(range);

  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  const ctx: AuthContext = {
    userId: user.id,
    email: user.email ?? "",
    supabase,
    serviceRoleSupabase: createServiceRoleSupabaseClient(),
  };

  const now = new Date();
  const currentPeriodStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
  const currentPeriodEnd = lastDayOfMonth(currentPeriodStart);
  // Prior month: subtract 1 month
  const prevMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const previousPeriodStart = `${prevMonth.getFullYear()}-${String(prevMonth.getMonth() + 1).padStart(2, "0")}-01`;
  const previousPeriodEnd = lastDayOfMonth(previousPeriodStart);

  const [trend, categorySlicesRaw, comparison, budgets, netWorthResult, profile, categories, displayProfile] =
    await Promise.all([
      getCashFlowTrend(ctx, months, currentPeriodStart),
      getCashFlowByCategory(ctx, { periodStart: currentPeriodStart, periodEnd: currentPeriodEnd }, "expense"),
      compareCashFlowPeriods(
        ctx,
        { periodStart: currentPeriodStart, periodEnd: currentPeriodEnd },
        { periodStart: previousPeriodStart, periodEnd: previousPeriodEnd },
      ),
      listBudgetsWithUsage(ctx, currentPeriodStart),
      getNetWorth(ctx),
      getProfile(ctx),
      listCategories(ctx),
      getProfileForDisplay(ctx).catch(() => null),
    ]);

  const masked = profile?.privacy_mode_enabled ?? false;
  const currency = netWorthResult.netWorth.currencyCode;

  const trendPoints: CashFlowTrendPointPlain[] = trend.map((p) => ({
    periodStart: p.periodStart,
    incomeMinor: p.totals.incomeMinor,
    expenseMinor: p.totals.expenseMinor,
  }));

  const currentMonth = trend.at(-1)?.totals ?? { incomeMinor: 0, expenseMinor: 0, refundMinor: 0, netMinor: 0 };

  const categoryById = new Map(categories.map((c) => [c.id, c]));
  const slices: CategorySlicePlain[] = categorySlicesRaw.map((c) => ({
    key: c.categoryId ?? "uncategorized",
    label: categoryById.get(c.categoryId ?? "")?.name ?? "Uncategorized",
    amountMinor: c.amountMinor,
    percent: c.percent,
  }));

  const budgetSummary: BudgetSummaryItem[] = budgets.slice(0, 8).map((b) => ({
    id: b.id,
    categoryName: categoryById.get(b.categoryId)?.name ?? "Category",
    limitMinor: b.limitMinor,
    spentMinor: b.spentMinor,
    percentUsed: b.percentUsed,
    status: b.status,
  }));

  const netWorth = {
    netWorthMinor: Number(netWorthResult.netWorth.amountMinorUnits),
    totalAssetsMinor: Number(netWorthResult.totalAssets.amountMinorUnits),
    totalLiabilitiesMinor: Number(netWorthResult.totalLiabilities.amountMinorUnits),
    currency: netWorthResult.netWorth.currencyCode,
  };

  const navAvatarUrl: string | null =
    displayProfile?.avatarSignedUrl ??
    (user.user_metadata?.avatar_url as string | null ?? null);

  return (
    <AppShell
      rail={
        <NavigationRail
          brand={<img src="/spencare-icon.svg" alt="Spenmate" width={24} height={24} className="shrink-0" />}
          items={PRIMARY_NAV_ITEMS}
          extraFooterSlot={
            <>
              <PrivacyModeToggle initialEnabled={masked} />
              <NotificationBell />
            </>
          }
          userProfile={{ name: profile?.display_name ?? null, email: user.email ?? "", avatarUrl: navAvatarUrl }}
        />
      }
    >
      <div className="mx-auto max-w-2xl">
        <CashFlowTabs active="analytics" />
      </div>
      <div className="mx-auto max-w-2xl py-8">
        <AnalyticsDashboard
          range={range}
          trendPoints={trendPoints}
          currentMonth={currentMonth}
          comparison={comparison}
          slices={slices}
          budgets={budgetSummary}
          netWorth={netWorth}
          currency={currency}
          masked={masked}
        />
      </div>
    </AppShell>
  );
}
