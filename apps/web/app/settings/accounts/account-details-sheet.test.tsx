import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { AccountRow } from "@spencare/domain-application";
import { AccountDetailsSheet } from "./account-details-sheet";

const { finalizeDraft, saveReview } = vi.hoisted(() => ({
  finalizeDraft: vi.fn(async () => ({ obligationId: "obligation", duplicate: false })),
  saveReview: vi.fn(async () => undefined),
}));
vi.mock("./actions", () => ({
  finalizeStatementAction: finalizeDraft,
  updateStatementReviewAction: saveReview,
}));

const creditCard: AccountRow = {
  id: "acc-cc",
  user_id: "u1",
  type: "credit_card",
  name: "IDFC First Millennia",
  currency: "INR",
  balance_minor: 0,
  credit_limit_minor: 10000000,
  credit_used_minor: -999999,
  card_debt_minor: 2500000,
  issuer_credit_balance_minor: 0,
  cash_advance_pool_minor: 0,
  available_credit_minor: 7500000,
  utilization_percent: 25,
  market_value_minor: null,
  is_archived: false,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  // Single-date model: statement_close_day=null; component checks both fields
  // to determine isTwoDate, so null here keeps single-date rendering.
  statement_close_day: null,
  payment_due_day: 5,
  institution: null,
  last4: null,

  card_network: null,
};

function baseProps() {
  return {
    open: true,
    onOpenChange: () => {},
    masked: false,
    goalReserveMinor: 0,
    commitmentReserveMinor: 0,
    cardReserveMinor: 0,
    cardReserveDetails: [],
  };
}

describe("<AccountDetailsSheet> — credit card billing (single-date model)", () => {
  it("shows distinct total outstanding, billed, and unbilled sections", () => {
    render(
      <AccountDetailsSheet
        account={creditCard}
        {...baseProps()}
        billingStatus={{ statementBalanceMinor: 2000000, paymentStatus: "due_soon", obligationStatus: "unpaid" }}
      />,
    );
    expect(screen.getByText("Credit limit")).toBeInTheDocument();
    expect(screen.getByText("Available credit")).toBeInTheDocument();
    expect(screen.getByText("Total outstanding")).toBeInTheDocument();
    expect(screen.getByText("Billed")).toBeInTheDocument();
    expect(screen.getByText("Unbilled")).toBeInTheDocument();
    expect(screen.getByText("Payment due day")).toBeInTheDocument();
    expect(screen.getByText("Statement amount")).toBeInTheDocument();
    expect(screen.getByText("Payment due date")).toBeInTheDocument();
    expect(screen.getByText("Payment status")).toBeInTheDocument();
    // Old statement-close terminology is gone from the active UI.
    expect(screen.queryByText(/statement closes?/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/next statement close/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/next payment due/i)).not.toBeInTheDocument();
  });

  it("shows statement amount, paid, remaining, and payment status", () => {
    render(
      <AccountDetailsSheet
        account={creditCard}
        {...baseProps()}
        billingStatus={{ statementBalanceMinor: 2000000, paymentStatus: "due_soon", obligationStatus: "unpaid" }}
      />,
    );
    expect(screen.getByText("Statement amount")).toBeInTheDocument();
    expect(screen.getByText("Paid")).toBeInTheDocument();
    expect(screen.getByText("Remaining")).toBeInTheDocument();
    expect(screen.getByText("Due soon")).toBeInTheDocument();
  });

  it("keeps statement due separate from total outstanding liability and exposes history/open cycle", async () => {
    const user = userEvent.setup();
    render(
      <AccountDetailsSheet
        account={{ ...creditCard, statement_close_day: 20, due_date_relationship: "following_month" }}
        {...baseProps()}
        billingStatus={{
          statementBalanceMinor: 400000,
          paymentStatus: "due_soon",
          obligationStatus: "unpaid",
          obligationId: "current-obligation",
          dueDate: "2026-12-05",
          statementDate: "2026-11-20",
          periodStart: "2026-10-20",
          periodEnd: "2026-11-19",
          paidMinor: 0,
          remainingMinor: 400000,
        }}
        statementHistory={[{
          id: "statement-1",
          accountId: "acc-cc",
          statementDate: "2026-11-20",
          periodStart: "2026-10-20",
          periodEnd: "2026-11-19",
          statementBalanceMinor: 400000,
          paidMinor: 0,
          adjustmentsMinor: 0,
          remainingMinor: 400000,
          status: "unpaid",
          dueDate: "2026-12-05",
          minimumAmountDueMinor: null,
        }]}
        onLoadUnbilledActivity={async () => ({
          periodStart: "2026-11-20",
          periodEndExclusive: "2026-12-20",
          transactions: [{
            id: "unbilled-1",
            merchant: "Cafe",
            itemName: null,
            amountMinor: 12500,
            occurredAt: "2026-12-01",
            categoryId: null,
          }],
        })}
        onLoadStatementLines={async (obligationId) => [{
          id: `line-${obligationId}`,
          merchant: obligationId === "current-obligation" ? "Market" : "Previous purchase",
          itemName: null,
          amountMinor: 22500,
          occurredAt: "2026-11-02",
          categoryId: null,
        }]}
      />,
    );
    expect(screen.getByText("Total outstanding")).toBeInTheDocument();
    expect(screen.getByText("Current statement amount due")).toBeInTheDocument();
    expect(screen.getByText("Unbilled amount")).toBeInTheDocument();
    expect(screen.getByText("Statement History")).toBeInTheDocument();
    expect(screen.getByText("Unbilled transactions")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /20 Nov 2026/ }));
    expect(await screen.findByText("Period")).toBeInTheDocument();
    expect(await screen.findByText("Previous purchase")).toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: "View" })[0]!);
    expect(await screen.findByText("Market")).toBeInTheDocument();
    // After the billed "View" becomes "Hide", only the unbilled "View" remains at index 0
    await user.click(screen.getByRole("button", { name: "View" }));
    expect(await screen.findByText("Cafe")).toBeInTheDocument();
  });

  it("labels an overdue bill clearly", () => {
    render(
      <AccountDetailsSheet
        account={creditCard}
        {...baseProps()}
        billingStatus={{ statementBalanceMinor: 2000000, paymentStatus: "overdue", obligationStatus: "unpaid" }}
      />,
    );
    expect(screen.getByText("Overdue")).toBeInTheDocument();
  });

  it("persists Billed/Unbilled selection and confirms the reviewed statement", async () => {
    const user = userEvent.setup();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(
      <AccountDetailsSheet
        account={creditCard}
        {...baseProps()}
        billingStatus={{ statementBalanceMinor: 2000000, paymentStatus: "due_soon", obligationStatus: "unpaid" }}
        statementDrafts={[{
          id: "draft-1",
          accountId: "acc-cc",
          statementDate: "2026-11-20",
          periodStart: "2026-10-20",
          periodEnd: "2026-11-19",
          dueDate: "2026-12-05",
          status: "review",
          items: [{
            id: "txn-1", draftItemId: "draft-item-1", merchant: "Boundary purchase",
            itemName: null, amountMinor: 12500, occurredAt: "2026-11-20T17:45:00+05:30",
            categoryId: null, reviewRequired: true, isBilled: true, carriedForward: false,
          }],
        }]}
      />,
    );
    const billedToggle = screen.getByRole("checkbox", { name: /Boundary purchase/ });
    expect(billedToggle).toBeChecked();
    expect(screen.getByText(/20 Nov 2026, 5:45 pm/)).toBeInTheDocument();
    await user.click(billedToggle);
    expect(saveReview).toHaveBeenCalledWith("draft-1", [{ itemId: "draft-item-1", isBilled: false }]);
    await user.click(screen.getByRole("button", { name: "Confirm statement" }));
    expect(finalizeDraft).toHaveBeenCalledWith("draft-1");
  });

  it("does not render a Bill section when the bill due day isn't configured", () => {
    render(<AccountDetailsSheet account={{ ...creditCard, payment_due_day: null }} {...baseProps()} />);
    expect(screen.queryByText("Billed")).not.toBeInTheDocument();
    expect(screen.queryByText("Bill due")).not.toBeInTheDocument();
  });

  it("shows a Pay bill CTA when a bank/cash source is available and a remaining balance exists", () => {
    const bank: AccountRow = {
      ...creditCard,
      id: "acc-bank",
      type: "bank",
      name: "HDFC Savings",
      balance_minor: 10000000,
      credit_limit_minor: null,
      credit_used_minor: null,
      statement_close_day: null,
      payment_due_day: null,
      institution: null,
      last4: null,

      card_network: null,
    };
    render(
      <AccountDetailsSheet
        account={creditCard}
        {...baseProps()}
        allAccounts={[creditCard, bank]}
        billingStatus={{ statementBalanceMinor: 2000000, paymentStatus: "due_soon", obligationStatus: "unpaid", obligationId: "obl-1" }}
      />,
    );
    expect(screen.getByRole("button", { name: /pay bill/i })).toBeInTheDocument();
  });

  it("hides the Pay bill CTA when no bank/cash sources are available", () => {
    render(
      <AccountDetailsSheet
        account={creditCard}
        {...baseProps()}
        allAccounts={[creditCard]}
        billingStatus={{ statementBalanceMinor: 2000000, paymentStatus: "due_soon", obligationStatus: "unpaid" }}
      />,
    );
    expect(screen.queryByRole("button", { name: /pay bill/i })).not.toBeInTheDocument();
  });
});

describe("<AccountDetailsSheet> — bank reserve breakdown", () => {
  const bank: AccountRow = {
    id: "acc-bank",
    user_id: "u1",
    type: "bank",
    name: "HDFC",
    currency: "INR",
    balance_minor: 3621956,
    credit_limit_minor: null,
    credit_used_minor: null,
    market_value_minor: null,
    is_archived: false,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    statement_close_day: null,
    payment_due_day: null,
    institution: null,
    last4: null,

    card_network: null,
  };

  const bankProps = {
    open: true,
    onOpenChange: () => {},
    masked: false,
    cardReserveMinor: 0,
    cardReserveDetails: [],
  };

  it("shows aggregate rows with 'None' when a category has no reservation", () => {
    render(
      <AccountDetailsSheet
        account={bank}
        {...bankProps}
        goalReserveMinor={0}
        commitmentReserveMinor={0}
      />,
    );
    // Two aggregate rows, each labelled "None" when zero.
    expect(screen.getByText("Reserved for goals")).toBeInTheDocument();
    expect(screen.getByText("Reserved for commitments")).toBeInTheDocument();
    expect(screen.getAllByText("None").length).toBeGreaterThanOrEqual(2);
  });

  it("exposes a chevron toggle on an aggregate row with items; collapsed by default (items hidden)", () => {
    render(
      <AccountDetailsSheet
        account={bank}
        {...bankProps}
        goalReserveMinor={2000000}
        commitmentReserveMinor={0}
        reserveBreakdown={{
          goals: [{ id: "g1", name: "Emergency Fund", reservedMinor: 2000000, targetMinor: 5000000, targetDate: "2026-12-31" }],
          commitments: [],
        }}
      />,
    );
    expect(screen.getByRole("button", { name: /toggle reserved for goals breakdown/i })).toBeInTheDocument();
    // Collapsed by default: item name NOT yet in the DOM.
    expect(screen.queryByText("Emergency Fund")).not.toBeInTheDocument();
  });

  it("expands to show per-goal items that reconcile to the aggregate", async () => {
    const user = (await import("@testing-library/user-event")).default.setup();
    render(
      <AccountDetailsSheet
        account={bank}
        {...bankProps}
        goalReserveMinor={2000000}
        commitmentReserveMinor={0}
        reserveBreakdown={{
          goals: [
            { id: "g1", name: "Emergency Fund", reservedMinor: 1500000, targetMinor: 5000000, targetDate: null },
            { id: "g2", name: "New Laptop", reservedMinor: 500000, targetMinor: 8000000, targetDate: null },
          ],
          commitments: [],
        }}
      />,
    );
    await user.click(screen.getByRole("button", { name: /toggle reserved for goals breakdown/i }));
    expect(screen.getByText("Emergency Fund")).toBeInTheDocument();
    expect(screen.getByText("New Laptop")).toBeInTheDocument();
    // 1500000 + 500000 = 2000000, matches the aggregate -- not displayed as a
    // separate total row here; the invariant is enforced by page.tsx which
    // derives both from the same source list.
  });

  it("expands commitments and labels a fully-protected one with 'Fully protected' (uses derivePreparationStatus)", async () => {
    const user = (await import("@testing-library/user-event")).default.setup();
    const today = new Date();
    const tomorrow = new Date(today.getTime() + 24 * 3600 * 1000);
    const nextPaymentDate = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, "0")}-${String(tomorrow.getDate()).padStart(2, "0")}`;

    render(
      <AccountDetailsSheet
        account={bank}
        {...bankProps}
        goalReserveMinor={0}
        commitmentReserveMinor={14900}
        reserveBreakdown={{
          goals: [],
          commitments: [
            {
              id: "cmt-1",
              name: "YouTube Premium",
              categoryName: "Subscriptions",
              frequency: "monthly",
              reservedMinor: 14900,
              nextPaymentAmountMinor: 14900,
              nextPaymentDate,
              nextOccurrenceReservedMinor: 14900, // fully protected
            },
          ],
        }}
      />,
    );
    await user.click(screen.getByRole("button", { name: /toggle reserved for commitments breakdown/i }));
    expect(screen.getByText("YouTube Premium")).toBeInTheDocument();
    expect(screen.getByText("Fully protected")).toBeInTheDocument();
  });

  it("includes the Available explanation copy so users know how the available amount is derived", () => {
    render(
      <AccountDetailsSheet
        account={bank}
        {...bankProps}
        goalReserveMinor={0}
        commitmentReserveMinor={0}
      />,
    );
    expect(
      screen.getByText(/available is your current balance after protecting money/i),
    ).toBeInTheDocument();
  });
});

// ── B1: formatAccountDisplayName adoption ───────────────────────────────────

describe("<AccountDetailsSheet> — account identity display (B1)", () => {
  const cardWithIdentity: AccountRow = {
    id: "acc-cc-identity",
    user_id: "u1",
    type: "credit_card",
    name: "IDFC First Millennia Credit Card",
    currency: "INR",
    balance_minor: 0,
    credit_limit_minor: 10000000,
    credit_used_minor: -999999,
    card_debt_minor: 2500000,
    issuer_credit_balance_minor: 0,
    cash_advance_pool_minor: 0,
    available_credit_minor: 7500000,
    utilization_percent: 25,
    market_value_minor: null,
    is_archived: false,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    statement_close_day: null,
    payment_due_day: 5,
    institution: "IDFC First Bank Credit Card",
    last4: "2168",

    card_network: null,
  };

  function props() {
    return {
      open: true,
      onOpenChange: () => {},
      masked: false,
      goalReserveMinor: 0,
      commitmentReserveMinor: 0,
      cardReserveMinor: 0,
      cardReserveDetails: [],
      cardObligation: null,
      billingStatus: null,
      unbilledActivity: null,
      currentStatementDraft: null,
    };
  }

  it("sheet title shows formatted name with last4 suffix", () => {
    render(<AccountDetailsSheet account={cardWithIdentity} {...props()} />);
    expect(screen.getByRole("heading", { name: "IDFC First Millennia Credit Card (•••• 2168)" })).toBeInTheDocument();
  });

  it("institution name is NOT used as the sheet title", () => {
    render(<AccountDetailsSheet account={cardWithIdentity} {...props()} />);
    expect(screen.queryByRole("heading", { name: /IDFC First Bank Credit Card/ })).not.toBeInTheDocument();
  });

  it("account without last4 shows name alone in sheet title", () => {
    const noSuffix = { ...cardWithIdentity, last4: null };
    render(<AccountDetailsSheet account={noSuffix} {...props()} />);
    expect(screen.getByRole("heading", { name: "IDFC First Millennia Credit Card" })).toBeInTheDocument();
  });
});
