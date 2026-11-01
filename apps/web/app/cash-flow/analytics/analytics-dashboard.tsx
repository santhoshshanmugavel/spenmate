"use client";

import { useRouter } from "next/navigation";
import { CashFlowTrendChart, type CashFlowTrendPointPlain } from "@/components/spencare/cash-flow-trend-chart";
import { CategorySpendingChart, type CategorySlicePlain } from "@/components/spencare/category-spending-chart";
import { formatMinorUnits } from "@/lib/currency-format";
import type { CashFlowTotals, CashFlowPeriodComparison } from "@spencare/domain-application";

export interface BudgetSummaryItem {
  id: string;
  categoryName: string;
  limitMinor: number;
  spentMinor: number;
  percentUsed: number;
  status: string;
}

interface NetWorthPlain {
  netWorthMinor: number;
  totalAssetsMinor: number;
  totalLiabilitiesMinor: number;
  currency: string;
}

interface Props {
  range: "3" | "6" | "12";
  trendPoints: CashFlowTrendPointPlain[];
  currentMonth: CashFlowTotals;
  comparison: CashFlowPeriodComparison;
  slices: CategorySlicePlain[];
  budgets: BudgetSummaryItem[];
  netWorth: NetWorthPlain;
  currency: string;
  masked: boolean;
}

function fmt(minorUnits: number, currency: string): string {
  const result = formatMinorUnits(BigInt(Math.round(Math.abs(minorUnits))), currency);
  return `${result.symbol}${result.integerPart}`;
}

function DeltaBadge({ deltaPercent, invert = false }: { deltaPercent: number | null; invert?: boolean }) {
  if (deltaPercent === null) return <span className="text-xs text-muted-foreground">new</span>;
  const positive = invert ? deltaPercent < 0 : deltaPercent > 0;
  const sign = deltaPercent > 0 ? "+" : "";
  return (
    <span className={`text-xs font-medium ${positive ? "text-green-600 dark:text-green-400" : "text-destructive"}`}>
      {sign}{deltaPercent.toFixed(1)}%
    </span>
  );
}

function SummaryCard({
  label,
  amountMinor,
  currency,
  masked,
  delta,
  invertDelta,
}: {
  label: string;
  amountMinor: number;
  currency: string;
  masked: boolean;
  delta: number | null;
  invertDelta?: boolean;
}) {
  const sign = amountMinor < 0 ? "-" : "";
  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 text-xl font-semibold">
        {masked ? <span className="text-muted-foreground">—</span> : `${sign}${fmt(amountMinor, currency)}`}
      </p>
      {!masked && (
        <div className="mt-1">
          <DeltaBadge deltaPercent={delta} invert={invertDelta} />
          <span className="ml-1 text-xs text-muted-foreground">vs last month</span>
        </div>
      )}
    </div>
  );
}

const STATUS_COLORS: Record<string, string> = {
  under: "bg-green-500",
  warning: "bg-yellow-500",
  over: "bg-destructive",
};

export function AnalyticsDashboard({
  range,
  trendPoints,
  currentMonth,
  comparison,
  slices,
  budgets,
  netWorth,
  currency,
  masked,
}: Props) {
  const router = useRouter();

  return (
    <div className="space-y-8">
      {/* Range selector */}
      <div className="flex items-center gap-2">
        <span className="text-sm text-muted-foreground">Trend window:</span>
        {(["3", "6", "12"] as const).map((r) => (
          <button
            key={r}
            onClick={() => router.push(`/cash-flow/analytics?range=${r}`)}
            aria-pressed={range === r}
            className={`rounded px-3 py-1 text-sm font-medium transition-colors ${
              range === r
                ? "bg-primary text-primary-foreground"
                : "bg-muted text-muted-foreground hover:text-foreground"
            }`}
          >
            {r}M
          </button>
        ))}
      </div>

      {/* This month summary */}
      <section aria-labelledby="analytics-summary-heading">
        <h2 id="analytics-summary-heading" className="mb-3 text-sm font-semibold text-muted-foreground uppercase tracking-wide">
          This month
        </h2>
        <div className="grid grid-cols-3 gap-3">
          <SummaryCard
            label="Income"
            amountMinor={currentMonth.incomeMinor}
            currency={currency}
            masked={masked}
            delta={comparison.income.deltaPercent}
          />
          <SummaryCard
            label="Expenses"
            amountMinor={currentMonth.expenseMinor}
            currency={currency}
            masked={masked}
            delta={comparison.expense.deltaPercent}
            invertDelta
          />
          <SummaryCard
            label="Net"
            amountMinor={currentMonth.netMinor}
            currency={currency}
            masked={masked}
            delta={comparison.net.deltaPercent}
          />
        </div>
      </section>

      {/* Net worth */}
      <section aria-labelledby="analytics-networth-heading">
        <h2 id="analytics-networth-heading" className="mb-3 text-sm font-semibold text-muted-foreground uppercase tracking-wide">
          Net worth
        </h2>
        <div className="rounded-lg border border-border bg-card p-4">
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-bold">
              {masked ? (
                <span className="text-muted-foreground">—</span>
              ) : (
                `${netWorth.netWorthMinor < 0 ? "-" : ""}${fmt(netWorth.netWorthMinor, netWorth.currency)}`
              )}
            </span>
          </div>
          {!masked && (
            <div className="mt-2 flex gap-6 text-sm text-muted-foreground">
              <span>Assets: {fmt(netWorth.totalAssetsMinor, netWorth.currency)}</span>
              <span>Liabilities: {fmt(netWorth.totalLiabilitiesMinor, netWorth.currency)}</span>
            </div>
          )}
        </div>
      </section>

      {/* Cash flow trend */}
      <section aria-labelledby="analytics-trend-heading">
        <h2 id="analytics-trend-heading" className="mb-3 text-sm font-semibold text-muted-foreground uppercase tracking-wide">
          {range}-month trend
        </h2>
        {trendPoints.length > 0 ? (
          <div className="rounded-lg border border-border bg-card p-4">
            <CashFlowTrendChart points={trendPoints} currency={currency} masked={masked} />
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">No transaction data yet.</p>
        )}
      </section>

      {/* Category breakdown */}
      <section aria-labelledby="analytics-categories-heading">
        <h2 id="analytics-categories-heading" className="mb-3 text-sm font-semibold text-muted-foreground uppercase tracking-wide">
          Spending by category
        </h2>
        {slices.length > 0 ? (
          <div className="rounded-lg border border-border bg-card p-4">
            <CategorySpendingChart slices={slices} currency={currency} masked={masked} />
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">No expense transactions this month.</p>
        )}
      </section>

      {/* Budget utilization */}
      {budgets.length > 0 && (
        <section aria-labelledby="analytics-budgets-heading">
          <h2 id="analytics-budgets-heading" className="mb-3 text-sm font-semibold text-muted-foreground uppercase tracking-wide">
            Budget utilization
          </h2>
          <div className="rounded-lg border border-border bg-card divide-y divide-border">
            {budgets.map((b) => (
              <div key={b.id} className="px-4 py-3">
                <div className="flex items-center justify-between text-sm">
                  <span className="font-medium">{b.categoryName}</span>
                  <span className="text-muted-foreground">
                    {masked ? "—" : `${fmt(b.spentMinor, currency)} / ${fmt(b.limitMinor, currency)}`}
                  </span>
                </div>
                {!masked && (
                  <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
                    <div
                      className={`h-full rounded-full transition-all ${STATUS_COLORS[b.status] ?? "bg-primary"}`}
                      style={{ width: `${Math.min(b.percentUsed, 100)}%` }}
                      role="progressbar"
                      aria-valuenow={Math.round(b.percentUsed)}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-label={`${b.categoryName} budget ${Math.round(b.percentUsed)}% used`}
                    />
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
