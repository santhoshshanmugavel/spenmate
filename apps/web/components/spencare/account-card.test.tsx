import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "jest-axe";
import { describe, expect, it, vi } from "vitest";
import type { AccountRow } from "@spencare/domain-application";
import { AccountCard, accountsNeedingIdDisambiguation } from "./account-card";

const bank: AccountRow = {
  id: "acc-1",
  user_id: "u1",
  type: "bank",
  name: "HDFC Savings",
  currency: "INR",
  balance_minor: 12500000,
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

const creditCard: AccountRow = {
  ...bank,
  id: "acc-cc",
  type: "credit_card",
  credit_limit_minor: 20000000,
  credit_used_minor: 18500000,
  card_debt_minor: 18500000,
  issuer_credit_balance_minor: 0,
  cash_advance_pool_minor: 0,
  available_credit_minor: 1500000,
  utilization_percent: 92.5,
};

describe("<AccountCard> — accessibility", () => {
  it("has no axe violations (bank)", async () => {
    const { container } = render(
      <AccountCard account={bank} masked={false} onEdit={() => {}} onDelete={() => {}} />,
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it("has no axe violations (credit card, with utilization bar)", async () => {
    const { container } = render(
      <AccountCard account={creditCard} masked={false} onEdit={() => {}} onDelete={() => {}} />,
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it("Actions trigger is touch-sized (44px minimum target)", () => {
    render(<AccountCard account={bank} masked={false} onEdit={() => {}} onDelete={() => {}} />);
    expect(screen.getByRole("button", { name: "Actions for HDFC Savings" })).toHaveAttribute(
      "data-size",
      "touch",
    );
  });
});

describe("<AccountCard> — Actions menu (SP-238/SP-239)", () => {
  it("calls onEdit / onDelete via the menu, not directly on card click", async () => {
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    const user = userEvent.setup();
    render(<AccountCard account={bank} masked={false} onEdit={onEdit} onDelete={onDelete} />);
    await user.click(screen.getByRole("button", { name: "Actions for HDFC Savings" }));
    await user.click(screen.getByRole("menuitem", { name: "Edit account" }));
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("Delete is the destructive-styled item", async () => {
    const user = userEvent.setup();
    render(<AccountCard account={bank} masked={false} onEdit={() => {}} onDelete={() => {}} />);
    await user.click(screen.getByRole("button", { name: "Actions for HDFC Savings" }));
    expect(screen.getByRole("menuitem", { name: "Delete account" })).toHaveAttribute(
      "data-variant",
      "destructive",
    );
  });
});

describe("<AccountCard> — credit card utilization", () => {
  it("colors the utilization bar danger at high usage (91% here), success at low usage", () => {
    const { rerender } = render(
      <AccountCard account={creditCard} masked={false} onEdit={() => {}} onDelete={() => {}} />,
    );
    expect(document.querySelector('[data-slot="progress-indicator"]')).toHaveClass("bg-destructive");

    rerender(
      <AccountCard
        account={{
          ...creditCard,
          credit_used_minor: -999999,
          card_debt_minor: 1000000,
          available_credit_minor: 19000000,
          utilization_percent: 5,
        }}
        masked={false}
        onEdit={() => {}}
        onDelete={() => {}}
      />,
    );
    expect(document.querySelector('[data-slot="progress-indicator"]')).toHaveClass("bg-success");
  });
});

// ── B1: formatAccountDisplayName adoption ───────────────────────────────────

describe("<AccountCard> — account identity display (B1)", () => {
  const bankWithIdentity: AccountRow = {
    id: "acc-id-1",
    user_id: "u1",
    type: "bank",
    name: "HDFC Savings Account",
    currency: "INR",
    balance_minor: 10000000,
    credit_limit_minor: null,
    credit_used_minor: null,
    market_value_minor: null,
    is_archived: false,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    statement_close_day: null,
    payment_due_day: null,
    institution: "HDFC Bank",
    last4: "8584",

    card_network: null,
  };

  const cardWithIdentity: AccountRow = {
    id: "acc-cc-id",
    user_id: "u1",
    type: "credit_card",
    name: "IDFC First Millennia Credit Card",
    currency: "INR",
    balance_minor: 0,
    credit_limit_minor: 20000000,
    credit_used_minor: 5000000,
    card_debt_minor: 5000000,
    issuer_credit_balance_minor: 0,
    cash_advance_pool_minor: 0,
    available_credit_minor: 15000000,
    utilization_percent: 25,
    market_value_minor: null,
    is_archived: false,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    statement_close_day: null,
    payment_due_day: null,
    institution: "IDFC First Bank Credit Card",
    last4: "2168",

    card_network: null,
  };

  const cardWithIdentity2: AccountRow = {
    ...cardWithIdentity,
    id: "acc-cc-id-2",
    name: "IDFC First Power Plus Credit Card",
    last4: "8153",

    card_network: null,
  };

  it("bank: shows formatted name with last4 suffix in primary label", () => {
    render(<AccountCard account={bankWithIdentity} masked={false} onEdit={() => {}} onDelete={() => {}} />);
    expect(screen.getByText("HDFC Savings Account (•••• 8584)")).toBeInTheDocument();
  });

  it("bank: institution name is NOT substituted for account name", () => {
    render(<AccountCard account={bankWithIdentity} masked={false} onEdit={() => {}} onDelete={() => {}} />);
    expect(screen.queryByText("HDFC Bank (•••• 8584)")).not.toBeInTheDocument();
  });

  it("credit card: shows formatted card name with last4 suffix in primary label", () => {
    render(<AccountCard account={cardWithIdentity} masked={false} onEdit={() => {}} onDelete={() => {}} />);
    expect(screen.getByText("IDFC First Millennia Credit Card (•••• 2168)")).toBeInTheDocument();
  });

  it("credit card: actions button aria-label uses formatted name", () => {
    render(<AccountCard account={cardWithIdentity} masked={false} onEdit={() => {}} onDelete={() => {}} />);
    expect(screen.getByRole("button", { name: "Actions for IDFC First Millennia Credit Card (•••• 2168)" })).toBeInTheDocument();
  });

  it("two IDFC First cards remain visually distinguishable", () => {
    const { unmount } = render(<AccountCard account={cardWithIdentity} masked={false} onEdit={() => {}} onDelete={() => {}} />);
    expect(screen.getByText("IDFC First Millennia Credit Card (•••• 2168)")).toBeInTheDocument();
    unmount();
    render(<AccountCard account={cardWithIdentity2} masked={false} onEdit={() => {}} onDelete={() => {}} />);
    expect(screen.getByText("IDFC First Power Plus Credit Card (•••• 8153)")).toBeInTheDocument();
  });

  it("account without last4 still shows name correctly (null-safe)", () => {
    const noSuffix = { ...bankWithIdentity, last4: null };
    render(<AccountCard account={noSuffix} masked={false} onEdit={() => {}} onDelete={() => {}} />);
    expect(screen.getByText("HDFC Savings Account")).toBeInTheDocument();
  });
});

// ── last4 screen-reader pronunciation (space-separated digits in aria-label) ─

describe("<AccountCard> — last4 accessible pronunciation", () => {
  const bankWithIdentity: AccountRow = {
    ...bank,
    id: "acc-id-1",
    name: "HDFC Savings Account",
    institution: "HDFC Bank",
    last4: "8584",

    card_network: null,
  };

  it("visible text keeps the bare last4 run, unspaced", () => {
    render(<AccountCard account={bankWithIdentity} masked={false} onEdit={() => {}} onDelete={() => {}} />);
    expect(screen.getByText("HDFC Savings Account (•••• 8584)")).toBeInTheDocument();
  });

  it("the name's accessible name space-separates the last4 digits", () => {
    render(<AccountCard account={bankWithIdentity} masked={false} onEdit={() => {}} onDelete={() => {}} />);
    expect(screen.getByText("HDFC Savings Account (•••• 8584)")).toHaveAttribute(
      "aria-label",
      "HDFC Savings Account (•••• 8 5 8 4)",
    );
  });

  it("the Actions button aria-label keeps the original un-spaced wording (unaffected by the digit-spacing fix)", () => {
    render(<AccountCard account={bankWithIdentity} masked={false} onEdit={() => {}} onDelete={() => {}} />);
    expect(
      screen.getByRole("button", { name: "Actions for HDFC Savings Account (•••• 8584)" }),
    ).toBeInTheDocument();
  });

  it("an account with no last4 gets a plain-name aria-label, with nothing to space out", () => {
    const noIdentity = { ...bank, id: "acc-no-id", name: "Cash", institution: null, last4: null };
    render(<AccountCard account={noIdentity} masked={false} onEdit={() => {}} onDelete={() => {}} />);
    expect(screen.getByText("Cash")).toHaveAttribute("aria-label", "Cash");
  });
});

// ── Legacy name-collision disambiguation (both institution and last4 absent) ─

describe("<AccountCard> — legacy name-collision disambiguation", () => {
  const legacyA: AccountRow = { ...bank, id: "11111111-aaaa-4aaa-8aaa-aaaaaaaa1234", name: "Savings", institution: null, last4: null };
  const legacyB: AccountRow = { ...bank, id: "22222222-bbbb-4bbb-8bbb-bbbbbbbb5678", name: "Savings", institution: null, last4: null };

  it("accountsNeedingIdDisambiguation flags both accounts sharing a name with no institution/last4", () => {
    const ids = accountsNeedingIdDisambiguation([legacyA, legacyB]);
    expect(ids.has(legacyA.id)).toBe(true);
    expect(ids.has(legacyB.id)).toBe(true);
  });

  it("accountsNeedingIdDisambiguation does not flag a unique name even without institution/last4", () => {
    const unique: AccountRow = { ...bank, id: "acc-unique", name: "Cash", institution: null, last4: null };
    const ids = accountsNeedingIdDisambiguation([legacyA, unique]);
    expect(ids.has(unique.id)).toBe(false);
  });

  it("accountsNeedingIdDisambiguation does not flag a colliding name when one side has an institution or last4", () => {
    const withIdentity: AccountRow = { ...legacyA, id: "acc-with-identity", institution: "HDFC Bank" };
    const ids = accountsNeedingIdDisambiguation([withIdentity, legacyB]);
    expect(ids.has(withIdentity.id)).toBe(false);
    expect(ids.has(legacyB.id)).toBe(false);
  });

  it("shows an id-ending suffix, distinct per card, when hasNameCollision is passed for a true collision", () => {
    const { container, unmount } = render(<AccountCard account={legacyA} masked={false} onEdit={() => {}} onDelete={() => {}} hasNameCollision />);
    expect(container.querySelector("p[aria-label]")?.textContent).toBe("Savings (ID ending 1234)");
    unmount();

    const { container: container2 } = render(<AccountCard account={legacyB} masked={false} onEdit={() => {}} onDelete={() => {}} hasNameCollision />);
    expect(container2.querySelector("p[aria-label]")?.textContent).toBe("Savings (ID ending 5678)");
  });

  it("the id-ending suffix is also reflected in the accessible name", () => {
    const { container } = render(<AccountCard account={legacyA} masked={false} onEdit={() => {}} onDelete={() => {}} hasNameCollision />);
    expect(container.querySelector("p[aria-label]")).toHaveAttribute("aria-label", "Savings, ID ending 1234");
    expect(screen.getByRole("button", { name: "Actions for Savings, ID ending 1234" })).toBeInTheDocument();
  });

  it("does not show the suffix when hasNameCollision is omitted (default false) -- AccountCard never guesses on its own", () => {
    const { container } = render(<AccountCard account={legacyA} masked={false} onEdit={() => {}} onDelete={() => {}} />);
    expect(container.querySelector("p[aria-label]")?.textContent).toBe("Savings");
    expect(screen.queryByText(/ID ending/)).not.toBeInTheDocument();
  });

  it("does not show the suffix when the account has an institution or last4, even if hasNameCollision is true", () => {
    const withIdentity: AccountRow = { ...legacyA, institution: "HDFC Bank" };
    const { container } = render(<AccountCard account={withIdentity} masked={false} onEdit={() => {}} onDelete={() => {}} hasNameCollision />);
    expect(container.querySelector("p[aria-label]")?.textContent).toBe("Savings");
    expect(screen.queryByText(/ID ending/)).not.toBeInTheDocument();
  });

  it("has no axe violations with the id-ending suffix visible", async () => {
    const { container } = render(
      <AccountCard account={legacyA} masked={false} onEdit={() => {}} onDelete={() => {}} hasNameCollision />,
    );
    expect(await axe(container)).toHaveNoViolations();
  });
});

// ── card_network badge (Wave 1) ───────────────────────────────────────────────

describe("<AccountCard> — card_network badge (Wave 1)", () => {
  it("shows the network shortLabel badge for a credit card with a known network", () => {
    const ccVisa: AccountRow = { ...creditCard, card_network: "visa" };
    render(<AccountCard account={ccVisa} masked={false} onEdit={() => {}} onDelete={() => {}} />);
    expect(screen.getByText("Visa")).toBeInTheDocument();
  });

  it("shows MC shortLabel for the mastercard network", () => {
    const ccMC: AccountRow = { ...creditCard, card_network: "mastercard" };
    render(<AccountCard account={ccMC} masked={false} onEdit={() => {}} onDelete={() => {}} />);
    expect(screen.getByText("MC")).toBeInTheDocument();
  });

  it("shows RuPay shortLabel for the rupay network", () => {
    const ccRuPay: AccountRow = { ...creditCard, card_network: "rupay" };
    render(<AccountCard account={ccRuPay} masked={false} onEdit={() => {}} onDelete={() => {}} />);
    expect(screen.getByText("RuPay")).toBeInTheDocument();
  });

  it("shows Amex shortLabel for the amex network", () => {
    const ccAmex: AccountRow = { ...creditCard, card_network: "amex" };
    render(<AccountCard account={ccAmex} masked={false} onEdit={() => {}} onDelete={() => {}} />);
    expect(screen.getByText("Amex")).toBeInTheDocument();
  });

  it("does not show a badge when card_network is null", () => {
    render(<AccountCard account={creditCard} masked={false} onEdit={() => {}} onDelete={() => {}} />);
    // creditCard fixture has card_network: null; only the type label should show
    expect(screen.queryByText("Visa")).not.toBeInTheDocument();
    expect(screen.queryByText("MC")).not.toBeInTheDocument();
    expect(screen.queryByText("RuPay")).not.toBeInTheDocument();
  });

  it("does not show a badge for the 'other' network — the escape-hatch option stays silent", () => {
    const ccOther: AccountRow = { ...creditCard, card_network: "other" };
    render(<AccountCard account={ccOther} masked={false} onEdit={() => {}} onDelete={() => {}} />);
    expect(screen.queryByText("Other")).not.toBeInTheDocument();
    expect(screen.queryByText("Other / Regional")).not.toBeInTheDocument();
  });

  it("does not show a network badge on a bank account (type guard)", () => {
    const bankWithNetwork: AccountRow = { ...bank, card_network: "visa" };
    render(<AccountCard account={bankWithNetwork} masked={false} onEdit={() => {}} onDelete={() => {}} />);
    expect(screen.queryByText("Visa")).not.toBeInTheDocument();
  });

  it("passes axe check with the network badge visible", async () => {
    const ccVisa: AccountRow = { ...creditCard, card_network: "visa" };
    const { container } = render(
      <AccountCard account={ccVisa} masked={false} onEdit={() => {}} onDelete={() => {}} />,
    );
    expect(await axe(container)).toHaveNoViolations();
  });
});
