import { render, screen } from "@testing-library/react";
import { axe } from "jest-axe";
import { describe, expect, it } from "vitest";
import { CashFlowTabs } from "./cash-flow-tabs";

describe("<CashFlowTabs>", () => {
  it("has no axe violations", async () => {
    const { container } = render(<CashFlowTabs active="upcoming" />);
    expect(await axe(container)).toHaveNoViolations();
  });

  it("renders all tabs as real links, Bills and Investigate are not present", () => {
    render(<CashFlowTabs active="transactions" />);
    expect(screen.getByRole("link", { name: "Overview" })).toHaveAttribute("href", "/cash-flow");
    expect(screen.getByRole("link", { name: "Transactions" })).toHaveAttribute("href", "/cash-flow/transactions");
    expect(screen.getByRole("link", { name: "Budgets" })).toHaveAttribute("href", "/cash-flow/budgets");
    expect(screen.getByRole("link", { name: "Commitments" })).toHaveAttribute("href", "/cash-flow/upcoming");
    expect(screen.getByRole("link", { name: "Analytics" })).toHaveAttribute("href", "/cash-flow/analytics");
    expect(screen.queryByRole("link", { name: "Bills" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Investigate" })).toBeNull();
  });

  it("renders the Review tab linking to /cash-flow/review", () => {
    render(<CashFlowTabs active="transactions" />);
    expect(screen.getByRole("link", { name: /review/i })).toHaveAttribute("href", "/cash-flow/review");
  });

  it("shows a pending badge on the Review tab when pendingReviewCount > 0", () => {
    render(<CashFlowTabs active="transactions" pendingReviewCount={3} />);
    expect(screen.getByLabelText("3 pending")).toBeInTheDocument();
  });

  it("does not show a badge when pendingReviewCount is 0", () => {
    render(<CashFlowTabs active="transactions" pendingReviewCount={0} />);
    expect(screen.queryByLabelText(/pending/i)).not.toBeInTheDocument();
  });

  it("caps the badge at 99+", () => {
    render(<CashFlowTabs active="transactions" pendingReviewCount={150} />);
    expect(screen.getByText("99+")).toBeInTheDocument();
  });

  it("marks the active tab distinctly from the others", () => {
    render(<CashFlowTabs active="upcoming" />);
    const upcoming = screen.getByRole("link", { name: "Commitments" });
    const budgets = screen.getByRole("link", { name: "Budgets" });
    expect(upcoming.className).not.toBe(budgets.className);
  });
});
