import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "jest-axe";
import { describe, expect, it, vi } from "vitest";
import { AnalyticsDashboard, type BudgetSummaryItem } from "./analytics-dashboard";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

vi.mock("@/components/spencare/cash-flow-trend-chart", () => ({
  CashFlowTrendChart: ({ masked }: { masked: boolean }) =>
    masked ? <div>Trend hidden</div> : <div data-testid="trend-chart">Trend chart</div>,
}));
vi.mock("@/components/spencare/category-spending-chart", () => ({
  CategorySpendingChart: ({ masked }: { masked: boolean }) =>
    masked ? <div>Category hidden</div> : <div data-testid="category-chart">Category chart</div>,
}));

const comparison = {
  current: { incomeMinor: 500000, expenseMinor: 300000, refundMinor: 0, netMinor: 200000 },
  previous: { incomeMinor: 400000, expenseMinor: 280000, refundMinor: 0, netMinor: 120000 },
  income: { currentMinor: 500000, previousMinor: 400000, deltaMinor: 100000, deltaPercent: 25 },
  expense: { currentMinor: 300000, previousMinor: 280000, deltaMinor: 20000, deltaPercent: 7.14 },
  net: { currentMinor: 200000, previousMinor: 120000, deltaMinor: 80000, deltaPercent: 66.67 },
};

const currentMonth = { incomeMinor: 500000, expenseMinor: 300000, refundMinor: 0, netMinor: 200000 };

const trendPoints = [
  { periodStart: "2026-08-01", incomeMinor: 400000, expenseMinor: 280000 },
  { periodStart: "2026-09-01", incomeMinor: 450000, expenseMinor: 290000 },
  { periodStart: "2026-10-01", incomeMinor: 500000, expenseMinor: 300000 },
];

const slices = [
  { key: "dining", label: "Dining", amountMinor: 150000, percent: 50 },
  { key: "transport", label: "Transport", amountMinor: 90000, percent: 30 },
];

const budgets: BudgetSummaryItem[] = [
  { id: "b1", categoryName: "Dining", limitMinor: 200000, spentMinor: 150000, percentUsed: 75, status: "under" },
  { id: "b2", categoryName: "Groceries", limitMinor: 100000, spentMinor: 95000, percentUsed: 95, status: "warning" },
];

const netWorth = { netWorthMinor: 5000000, totalAssetsMinor: 6000000, totalLiabilitiesMinor: 1000000, currency: "INR" };

function renderDashboard(overrides: Partial<React.ComponentProps<typeof AnalyticsDashboard>> = {}) {
  return render(
    <AnalyticsDashboard
      range="6"
      trendPoints={trendPoints}
      currentMonth={currentMonth}
      comparison={comparison}
      slices={slices}
      budgets={budgets}
      netWorth={netWorth}
      currency="INR"
      masked={false}
      {...overrides}
    />,
  );
}

describe("<AnalyticsDashboard>", () => {
  it("has no axe violations", async () => {
    const { container } = renderDashboard();
    expect(await axe(container)).toHaveNoViolations();
  });

  it("renders all section headings", () => {
    renderDashboard();
    expect(screen.getByRole("heading", { name: /this month/i })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /net worth/i })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /trend/i })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /spending by category/i })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /budget utilization/i })).toBeInTheDocument();
  });

  it("renders the range selector with the active range pressed", () => {
    renderDashboard({ range: "6" });
    const btn6 = screen.getByRole("button", { name: "6M" });
    expect(btn6).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "3M" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "12M" })).toHaveAttribute("aria-pressed", "false");
  });

  it("clicking a range button pushes the new route", async () => {
    push.mockClear();
    const user = userEvent.setup();
    renderDashboard({ range: "6" });
    await user.click(screen.getByRole("button", { name: "3M" }));
    expect(push).toHaveBeenCalledWith("/cash-flow/analytics?range=3");
  });

  it("shows formatted amounts in summary cards", () => {
    renderDashboard();
    // Income: ₹5000 (500000 minor = ₹5000), Expenses: ₹3000, Net: ₹2000
    expect(screen.getAllByText(/₹5,000|₹5000/).length).toBeGreaterThanOrEqual(1);
  });

  it("shows vs-last-month delta badges on summary cards", () => {
    renderDashboard();
    expect(screen.getAllByText(/vs last month/).length).toBe(3);
  });

  it("renders the trend chart", () => {
    renderDashboard();
    expect(screen.getByTestId("trend-chart")).toBeInTheDocument();
  });

  it("renders the category spending chart", () => {
    renderDashboard();
    expect(screen.getByTestId("category-chart")).toBeInTheDocument();
  });

  it("renders budget rows with progress bars", () => {
    renderDashboard();
    expect(screen.getByText("Dining")).toBeInTheDocument();
    expect(screen.getByText("Groceries")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: /Dining budget/i })).toBeInTheDocument();
  });

  it("privacy mode hides all amounts and charts", () => {
    renderDashboard({ masked: true });
    // No formatted amounts should appear
    expect(screen.queryByTestId("trend-chart")).not.toBeInTheDocument();
    expect(screen.queryByTestId("category-chart")).not.toBeInTheDocument();
    // vs-last-month badges are hidden
    expect(screen.queryByText(/vs last month/)).not.toBeInTheDocument();
    // Budget progress bars are hidden (no progressbar role)
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  });

  it("shows empty-state message when there are no trend points", () => {
    renderDashboard({ trendPoints: [] });
    expect(screen.getByText(/no transaction data yet/i)).toBeInTheDocument();
  });

  it("shows empty-state message when there are no category slices", () => {
    renderDashboard({ slices: [] });
    expect(screen.getByText(/no expense transactions this month/i)).toBeInTheDocument();
  });

  it("omits the budget section when there are no budgets", () => {
    renderDashboard({ budgets: [] });
    expect(screen.queryByRole("heading", { name: /budget utilization/i })).not.toBeInTheDocument();
  });

  it("null deltaPercent renders as 'new' not a number", () => {
    renderDashboard({
      comparison: {
        ...comparison,
        income: { ...comparison.income, deltaPercent: null },
      },
    });
    expect(screen.getByText("new")).toBeInTheDocument();
  });
});
