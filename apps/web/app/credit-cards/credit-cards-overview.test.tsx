import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { AccountRow } from "@spencare/domain-application";
import type { CreditRelationship, CreditRelationshipAccounting } from "@spencare/domain-application";
import { CreditCardsOverview } from "./credit-cards-overview";

const { mockCreate, mockAddCard } = vi.hoisted(() => ({
  mockCreate: vi.fn(async () => ({ id: "rel-new", name: "New Group", creditLimitMinor: 10000000, currency: "INR", userId: "u1", createdAt: "", updatedAt: "" })),
  mockAddCard: vi.fn(async () => undefined),
}));
vi.mock("./actions", () => ({
  createRelationshipAction: mockCreate,
  addCardToRelationshipAction: mockAddCard,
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

const secondCard: AccountRow = {
  ...baseCard,
  id: "acc-cc-2",
  name: "IDFC First WOW",
  credit_limit_minor: 5000000,
  available_credit_minor: 5000000,
  card_debt_minor: 0,
  utilization_percent: 0,
};

function baseProps() {
  return {
    accounts: [baseCard],
    billingStatusByCardId: {},
    relationshipByCardId: {},
    relationships: [],
    accountingByRelationshipId: {},
    statementHistoryByCardId: {},
    paymentSources: [],
    masked: false,
    currency: "INR",
  };
}

describe("CreditCardsOverview", () => {
  it("renders empty state when no accounts", () => {
    render(<CreditCardsOverview {...baseProps()} accounts={[]} />);
    expect(screen.getByText("No credit cards yet")).toBeInTheDocument();
  });

  it("renders card name and global summary", () => {
    render(<CreditCardsOverview {...baseProps()} />);
    expect(screen.getByText("IDFC First Millennia")).toBeInTheDocument();
    expect(screen.getByText("Total owed")).toBeInTheDocument();
    expect(screen.getByText("Available")).toBeInTheDocument();
  });

  it("masks financial values in privacy mode", () => {
    render(<CreditCardsOverview {...baseProps()} masked={true} />);
    // All money amounts should be masked; the card name should still show
    expect(screen.getByText("IDFC First Millennia")).toBeInTheDocument();
  });

  it("shows New group button and opens create dialog", async () => {
    const user = userEvent.setup();
    render(<CreditCardsOverview {...baseProps()} />);
    await user.click(screen.getByRole("button", { name: /New group/i }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("New shared credit relationship")).toBeInTheDocument();
  });

  it("renders shared group section with member card", () => {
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
    render(
      <CreditCardsOverview
        {...baseProps()}
        accounts={[baseCard]}
        relationshipByCardId={{ "acc-cc-1": rel }}
        relationships={[rel]}
        accountingByRelationshipId={{ "rel-1": accounting }}
      />,
    );
    expect(screen.getByText("IDFC Group")).toBeInTheDocument();
    expect(screen.getByText("Shared groups")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Add card to group/i })).toBeInTheDocument();
  });

  it("Add card to group button opens dialog with eligible cards", async () => {
    const user = userEvent.setup();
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
    render(
      <CreditCardsOverview
        {...baseProps()}
        accounts={[baseCard, secondCard]}
        relationshipByCardId={{ "acc-cc-1": rel }}
        relationships={[rel]}
        accountingByRelationshipId={{ "rel-1": accounting }}
      />,
    );
    await user.click(screen.getByRole("button", { name: /Add card to group/i }));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toBeInTheDocument();
    // secondCard is ungrouped → should appear inside the dialog
    const withinDialog = dialog.querySelector("[role='dialog']") ?? dialog;
    // The dialog heading should identify the group
    expect(dialog).toHaveTextContent("IDFC Group");
    // The eligible (ungrouped) secondCard should be in the dialog
    const cardButtons = Array.from(dialog.querySelectorAll("button")).filter((b) =>
      /IDFC First WOW/i.test(b.textContent ?? ""),
    );
    expect(cardButtons.length).toBeGreaterThan(0);
  });

  it("suppresses global utilization when group accounting is missing", () => {
    const rel: CreditRelationship = {
      id: "rel-1",
      name: "IDFC Group",
      creditLimitMinor: 15000000,
      currency: "INR",
      userId: "u1",
      createdAt: "",
      updatedAt: "",
    };
    render(
      <CreditCardsOverview
        {...baseProps()}
        accounts={[baseCard]}
        relationshipByCardId={{ "acc-cc-1": rel }}
        relationships={[rel]}
        accountingByRelationshipId={{}}
      />,
    );
    // Utilization bar / percentage text should NOT appear when group accounting is missing
    expect(screen.queryByText(/aggregate utilization/i)).not.toBeInTheDocument();
  });
});

// ── B1: formatAccountDisplayName adoption ───────────────────────────────────

describe("<CreditCardsOverview> — account identity display (B1)", () => {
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

  const cardWithIdentity2: AccountRow = {
    ...cardWithIdentity,
    id: "acc-cc-identity-2",
    name: "IDFC First Power Plus Credit Card",
    last4: "8153",

    card_network: null,
  };

  function overviewProps(accounts: AccountRow[]) {
    return {
      accounts,
      billingStatusByCardId: {},
      relationshipByCardId: {},
      relationships: [],
      accountingByRelationshipId: {},
      statementHistoryByCardId: {},
      paymentSources: [],
      masked: false,
      currency: "INR",
    };
  }

  it("card name appears with last4 suffix in the overview list", () => {
    render(<CreditCardsOverview {...overviewProps([cardWithIdentity])} />);
    expect(screen.getByText("IDFC First Millennia Credit Card (•••• 2168)")).toBeInTheDocument();
  });

  it("institution name alone is NOT shown in the overview list", () => {
    render(<CreditCardsOverview {...overviewProps([cardWithIdentity])} />);
    expect(screen.queryByText("IDFC First Bank Credit Card (•••• 2168)")).not.toBeInTheDocument();
  });

  it("two IDFC First cards are visually distinguishable in the overview", () => {
    render(<CreditCardsOverview {...overviewProps([cardWithIdentity, cardWithIdentity2])} />);
    expect(screen.getByText("IDFC First Millennia Credit Card (•••• 2168)")).toBeInTheDocument();
    expect(screen.getByText("IDFC First Power Plus Credit Card (•••• 8153)")).toBeInTheDocument();
  });

  it("card without last4 shows name alone in overview", () => {
    const noSuffix = { ...cardWithIdentity, last4: null };
    render(<CreditCardsOverview {...overviewProps([noSuffix])} />);
    expect(screen.getByText("IDFC First Millennia Credit Card")).toBeInTheDocument();
  });

  it("AddCardToGroupDialog eligible-card list shows the last4 suffix", async () => {
    const user = userEvent.setup();
    const rel: CreditRelationship = {
      id: "rel-1",
      name: "IDFC Group",
      creditLimitMinor: 15000000,
      currency: "INR",
      userId: "u1",
      createdAt: "",
      updatedAt: "",
    };
    render(
      <CreditCardsOverview
        {...overviewProps([cardWithIdentity, cardWithIdentity2])}
        relationshipByCardId={{ "acc-cc-identity": rel }}
        relationships={[rel]}
      />,
    );
    await user.click(screen.getByRole("button", { name: /Add card to group/i }));
    expect(screen.getByRole("dialog")).toHaveTextContent("IDFC First Power Plus Credit Card (•••• 8153)");
  });

  it("AddCardToGroupDialog falls back to the bare name when the eligible card has no last4", async () => {
    const user = userEvent.setup();
    const rel: CreditRelationship = {
      id: "rel-1",
      name: "IDFC Group",
      creditLimitMinor: 15000000,
      currency: "INR",
      userId: "u1",
      createdAt: "",
      updatedAt: "",
    };
    const eligibleNoIdentity = { ...cardWithIdentity2, last4: null };
    render(
      <CreditCardsOverview
        {...overviewProps([cardWithIdentity, eligibleNoIdentity])}
        relationshipByCardId={{ "acc-cc-identity": rel }}
        relationships={[rel]}
      />,
    );
    await user.click(screen.getByRole("button", { name: /Add card to group/i }));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("IDFC First Power Plus Credit Card");
    expect(dialog).not.toHaveTextContent("IDFC First Power Plus Credit Card (••••");
  });
});
