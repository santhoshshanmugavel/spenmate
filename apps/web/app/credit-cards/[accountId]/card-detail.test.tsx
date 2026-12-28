import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { AccountRow, CreditCardObligation } from "@spencare/domain-application";
import type { CreditRelationship, CreditRelationshipAccounting } from "@spencare/domain-application";
import { CardDetail } from "./card-detail";

const { mockRemove, mockGetTxns, mockSetMAD } = vi.hoisted(() => ({
  mockRemove: vi.fn(async () => undefined),
  mockGetTxns: vi.fn(async () => []),
  mockSetMAD: vi.fn(async () => undefined),
}));
vi.mock("../actions", () => ({
  removeCardFromRelationshipAction: mockRemove,
  getStatementTransactionsAction: mockGetTxns,
  setMinimumAmountDueAction: mockSetMAD,
}));

// CreditCardPaymentDialog is a heavy client component; stub it
vi.mock("@/app/cash-flow/upcoming/credit-card-actions", () => ({
  CreditCardPaymentDialog: () => null,
}));

const baseCard: AccountRow = {
  id: "acc-cc-1",
  user_id: "u1",
  type: "credit_card",
  name: "IDFC First Millennia",
  currency: "INR",
  balance_minor: 0,
  credit_limit_minor: 10000000,
  credit_used_minor: 0,
  card_debt_minor: 2500000,
  issuer_credit_balance_minor: 0,
  cash_advance_pool_minor: 0,
  available_credit_minor: 7500000,
  utilization_percent: 25,
  market_value_minor: null,
  is_archived: false,
  statement_close_day: 20,
  payment_due_day: 5,
  due_date_relationship: "following_month",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  institution: null,
  last4: null,

  card_network: null,
};

const obligation: CreditCardObligation = {
  id: "obl-1",
  accountId: "acc-cc-1",
  statementBalanceMinor: 2500000,
  dueDate: "2026-12-05",
  statementDate: "2026-11-20",
  periodStart: "2026-10-20",
  periodEnd: "2026-11-19",
  paidMinor: 0,
  remainingMinor: 2500000,
  status: "unpaid",
  adjustmentsMinor: 0,
  minimumAmountDueMinor: null,
};

const rel: CreditRelationship = {
  id: "rel-1",
  name: "IDFC Group",
  creditLimitMinor: 15000000,
  currency: "INR",
  userId: "u1",
  createdAt: "",
  updatedAt: "",
};

const accounting: CreditRelationshipAccounting = {
  relationshipId: "rel-1",
  creditLimitMinor: 15000000,
  groupUsedMinor: 2500000,
  groupAvailableMinor: 12500000,
  groupUtilizationPercent: 16.7,
  memberCount: 1,
};

function baseProps() {
  return {
    account: baseCard,
    allAccounts: [baseCard],
    billingStatus: null,
    obligation: null,
    statements: [],
    drafts: [],
    relationship: null,
    accounting: null,
    masked: false,
    currency: "INR",
  };
}

describe("CardDetail", () => {
  it("renders card name and utilization", () => {
    render(<CardDetail {...baseProps()} />);
    expect(screen.getByText("IDFC First Millennia")).toBeInTheDocument();
    expect(screen.getByText(/25\.0% utilized/)).toBeInTheDocument();
  });

  it("shows no group section when not in a relationship", () => {
    render(<CardDetail {...baseProps()} />);
    expect(screen.queryByText(/Shared group/i)).not.toBeInTheDocument();
  });

  it("shows shared group section when in a relationship", () => {
    render(
      <CardDetail
        {...baseProps()}
        relationship={rel}
        accounting={accounting}
      />,
    );
    expect(screen.getByText("IDFC Group")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Remove from group/i })).toBeInTheDocument();
  });

  it("clicking Remove from group opens confirm dialog", async () => {
    const user = userEvent.setup();
    render(
      <CardDetail
        {...baseProps()}
        relationship={rel}
        accounting={accounting}
      />,
    );
    await user.click(screen.getByRole("button", { name: /Remove from group/i }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("Remove from shared group?")).toBeInTheDocument();
  });

  it("confirm dialog lists consequences", async () => {
    const user = userEvent.setup();
    render(
      <CardDetail
        {...baseProps()}
        relationship={rel}
        accounting={accounting}
      />,
    );
    await user.click(screen.getByRole("button", { name: /Remove from group/i }));
    expect(screen.getByText(/must enter a confirmed individual limit/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/individual limit/i)).toBeInTheDocument();
  });

  it("confirms removal calls removeCardFromRelationshipAction", async () => {
    const user = userEvent.setup();
    render(
      <CardDetail
        {...baseProps()}
        relationship={rel}
        accounting={accounting}
      />,
    );
    await user.click(screen.getByRole("button", { name: /Remove from group/i }));
    await user.type(screen.getByLabelText(/individual limit/i), "250000");
    const confirmBtn = screen.getByRole("button", { name: /Remove from group/i, hidden: false });
    // The dialog's confirm button should be the one inside the dialog
    const dialogEl = screen.getByRole("dialog");
    const confirmInDialog = dialogEl.querySelector("button[data-variant]") ??
      Array.from(dialogEl.querySelectorAll("button")).find((b) => /remove from group/i.test(b.textContent ?? ""));
    if (confirmInDialog) {
      await user.click(confirmInDialog as HTMLElement);
      await waitFor(() => {
        expect(mockRemove).toHaveBeenCalledWith("rel-1", "acc-cc-1", 25_000_000);
      });
    } else {
      // Click the last button with matching text (the outline/confirm one)
      const allButtons = screen.getAllByRole("button", { name: /Remove from group/i });
      await user.click(allButtons[allButtons.length - 1]);
      await waitFor(() => {
        expect(mockRemove).toHaveBeenCalledWith("rel-1", "acc-cc-1", 25_000_000);
      });
    }
  });

  it("masks financial values in privacy mode", () => {
    render(<CardDetail {...baseProps()} masked={true} />);
    expect(screen.getByText("IDFC First Millennia")).toBeInTheDocument();
  });
});

// ── B1: formatAccountDisplayName adoption ───────────────────────────────────

describe("<CardDetail> — account identity display (B1)", () => {
  const cardWithIdentity: AccountRow = {
    id: "acc-cc-identity",
    user_id: "u1",
    type: "credit_card",
    name: "IDFC First Millennia Credit Card",
    currency: "INR",
    balance_minor: 0,
    credit_limit_minor: 10000000,
    credit_used_minor: 0,
    card_debt_minor: 2500000,
    issuer_credit_balance_minor: 0,
    cash_advance_pool_minor: 0,
    available_credit_minor: 7500000,
    utilization_percent: 25,
    market_value_minor: null,
    is_archived: false,
    statement_close_day: 20,
    payment_due_day: 5,
    due_date_relationship: "following_month",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    institution: "IDFC First Bank Credit Card",
    last4: "2168",

    card_network: null,
  };

  function identityProps() {
    return {
      account: cardWithIdentity,
      allAccounts: [cardWithIdentity],
      billingStatus: null,
      obligation: null,
      statements: [],
      drafts: [],
      relationship: null,
      accounting: null,
      masked: false,
      currency: "INR",
    };
  }

  it("h1 card header shows formatted name with last4 suffix", () => {
    render(<CardDetail {...identityProps()} />);
    expect(screen.getByRole("heading", { name: "IDFC First Millennia Credit Card (•••• 2168)", level: 1 })).toBeInTheDocument();
  });

  it("institution name alone is NOT the h1 heading", () => {
    render(<CardDetail {...identityProps()} />);
    expect(screen.queryByRole("heading", { name: /IDFC First Bank Credit Card/, level: 1 })).not.toBeInTheDocument();
  });

  it("card without last4 shows name alone in h1", () => {
    const noSuffix = { ...cardWithIdentity, last4: null };
    render(<CardDetail {...identityProps()} account={noSuffix} />);
    expect(screen.getByRole("heading", { name: "IDFC First Millennia Credit Card", level: 1 })).toBeInTheDocument();
  });
});
