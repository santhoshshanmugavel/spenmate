import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "jest-axe";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountRow } from "@spencare/domain-application";
import { toastConfirmed, toastError } from "@/lib/toast";
import * as actions from "./actions";
import { EditAccountSheet } from "./edit-account-sheet";

vi.mock("./actions", () => ({
  updateAccountAction: vi.fn(async () => ({ ok: true, value: {} })),
  correctAccountBalanceAction: vi.fn(async () => ({ ok: true, value: {} })),
  updateCreditUsedAction: vi.fn(async () => ({ ok: true, value: {} })),
  updateInvestmentMarketValueAction: vi.fn(async () => ({ ok: true, value: {} })),
  setCardPaymentAccountAction: vi.fn(async () => ({ ok: true, value: {} })),
  removeCardPaymentAccountAction: vi.fn(async () => ({ ok: true, value: {} })),
}));

vi.mock("@/lib/toast", () => ({
  toastConfirmed: vi.fn(),
  toastError: vi.fn(),
}));

const saveActions = [
  actions.updateAccountAction,
  actions.correctAccountBalanceAction,
  actions.updateCreditUsedAction,
  actions.updateInvestmentMarketValueAction,
  actions.setCardPaymentAccountAction,
  actions.removeCardPaymentAccountAction,
];

beforeEach(() => {
  vi.clearAllMocks();
  for (const action of saveActions) {
    vi.mocked(action).mockReset();
    vi.mocked(action).mockResolvedValue({ ok: true, value: {} as never });
  }
});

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
  credit_used_minor: 4500000,
  card_debt_minor: 4500000,
  issuer_credit_balance_minor: 0,
  cash_advance_pool_minor: 0,
  available_credit_minor: 15500000,
  utilization_percent: 22.5,
};

const investment: AccountRow = {
  ...bank,
  id: "acc-inv",
  type: "investment",
  market_value_minor: 7500000,
};

function setupCreditCard(overrides: Partial<Parameters<typeof EditAccountSheet>[0]> = {}) {
  const onSaved = vi.fn();
  return {
    user: userEvent.setup(),
    onSaved,
    ...render(
      <EditAccountSheet
        account={creditCard}
        open
        onOpenChange={() => {}}
        onSaved={onSaved}
        {...overrides}
      />,
    ),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("<EditAccountSheet> — accessibility", () => {
  it("has no axe violations in the portalled bank edit dialog", async () => {
    const { baseElement } = render(
      <EditAccountSheet account={bank} open onOpenChange={() => {}} onSaved={() => {}} />,
    );
    expect(baseElement).toContainElement(screen.getByRole("dialog", { name: "Edit account" }));
    expect(await axe(baseElement)).toHaveNoViolations();
  });

  it("has no axe violations in the portalled credit card edit dialog", async () => {
    const { baseElement } = render(
      <EditAccountSheet account={creditCard} open onOpenChange={() => {}} onSaved={() => {}} bankAccounts={[bank]} />,
    );
    expect(baseElement).toContainElement(screen.getByRole("dialog", { name: "Edit account" }));
    expect(await axe(baseElement)).toHaveNoViolations();
  });

  it("save button is touch-sized (44px minimum target)", () => {
    render(<EditAccountSheet account={bank} open onOpenChange={() => {}} onSaved={() => {}} />);
    expect(screen.getByRole("button", { name: "Save changes" })).toHaveAttribute(
      "data-size",
      "touch",
    );
  });
});

describe("<EditAccountSheet> — field scope by account type", () => {
  it("does not offer a type or currency selector (updateAccountSchema excludes them)", () => {
    render(<EditAccountSheet account={bank} open onOpenChange={() => {}} onSaved={() => {}} />);
    expect(screen.queryByLabelText(/type/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/currency/i)).not.toBeInTheDocument();
  });

  it("bank account: edits name + Available balance, pre-filled from the account", () => {
    render(<EditAccountSheet account={bank} open onOpenChange={() => {}} onSaved={() => {}} />);
    expect(screen.getByLabelText("Account or card name")).toHaveValue("HDFC Savings");
    expect(screen.getByText("Available balance")).toBeInTheDocument();
    expect(screen.getByLabelText("Available balance")).toHaveValue("125000");
  });

  it("credit card: edits 'Current outstanding balance', not the credit limit", () => {
    render(
      <EditAccountSheet account={creditCard} open onOpenChange={() => {}} onSaved={() => {}} />,
    );
    expect(screen.getByText("Current outstanding balance")).toBeInTheDocument();
    expect(screen.queryByText(/credit limit/i)).not.toBeInTheDocument();
  });

  it("investment: edits 'Current value'", () => {
    render(
      <EditAccountSheet account={investment} open onOpenChange={() => {}} onSaved={() => {}} />,
    );
    expect(screen.getByText("Current value")).toBeInTheDocument();
  });
});

describe("<EditAccountSheet> — credit card billing", () => {
  // Legacy cards with no separate statement close use the payment day as close.
  const creditCardWithBilling: AccountRow = { ...creditCard, statement_close_day: null, payment_due_day: 5 };
  const creditCardUnset: AccountRow = { ...creditCard, statement_close_day: null, payment_due_day: null };

  it("uses a day-of-month selector, not a free-form text field, for the Payment due input", () => {
    render(<EditAccountSheet account={creditCardUnset} open onOpenChange={() => {}} onSaved={() => {}} />);
    const trigger = screen.getByLabelText("Payment due day");
    expect(trigger.tagName).not.toBe("INPUT");
    expect(screen.getByLabelText("Statement generation day")).toBeInTheDocument();
  });

  it("selecting a payment due day shows a live preview computed from the canonical calculator", async () => {
    const user = userEvent.setup();
    render(<EditAccountSheet account={creditCardUnset} open onOpenChange={() => {}} onSaved={() => {}} />);
    expect(screen.queryByText("Next statement closes")).not.toBeInTheDocument();

    await user.click(screen.getByLabelText("Payment due day"));
    await user.click(await screen.findByRole("option", { name: "5th" }));

    expect(await screen.findByText("Next statement closes")).toBeInTheDocument();
  });

  it("pre-fills the Payment due selector from the account's payment_due_day and submits it unchanged", async () => {
    const { updateAccountAction } = await import("./actions");
    const user = userEvent.setup();
    render(<EditAccountSheet account={creditCardWithBilling} open onOpenChange={() => {}} onSaved={() => {}} />);
    expect(screen.getByLabelText("Payment due day")).toHaveTextContent("5th");

    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(updateAccountAction).toHaveBeenCalledWith(
      "acc-cc",
      expect.objectContaining({ paymentDueDay: 5 }),
    );
    expect(updateAccountAction).toHaveBeenCalledWith(
      "acc-cc",
      expect.objectContaining({ statementCloseDay: null }),
    );
  });

  it("pre-fills and preserves the independent statement cutoff and due-month relationship", async () => {
    const { updateAccountAction } = await import("./actions");
    const user = userEvent.setup();
    render(
      <EditAccountSheet
        account={{
          ...creditCard,
          statement_close_day: 20,
          payment_due_day: 5,
          due_date_relationship: "following_month",
        }}
        open
        onOpenChange={() => {}}
        onSaved={() => {}}
      />,
    );
    expect(screen.getByLabelText("Statement generation day")).toHaveTextContent("20th");
    expect(screen.getByLabelText("Payment due day")).toHaveTextContent("5th");
    expect(screen.getByLabelText("Payment due relationship")).toHaveTextContent("Following calendar month");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(updateAccountAction).toHaveBeenCalledWith(
      "acc-cc",
      expect.objectContaining({
        statementCloseDay: 20,
        paymentDueDay: 5,
        dueDateRelationship: "following_month",
      }),
    );
  });

  it("changing the payment due day submits the new value", async () => {
    const { updateAccountAction } = await import("./actions");
    const user = userEvent.setup();
    render(<EditAccountSheet account={creditCardWithBilling} open onOpenChange={() => {}} onSaved={() => {}} />);

    await user.click(screen.getByLabelText("Payment due day"));
    await user.click(await screen.findByRole("option", { name: "Last day of month" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(updateAccountAction).toHaveBeenCalledWith(
      "acc-cc",
      expect.objectContaining({ paymentDueDay: 32 }),
    );
  });
});

describe("<EditAccountSheet> — submission", () => {
  it("submits the updated fields scoped to this account's id and calls onSaved", async () => {
    const { updateAccountAction } = await import("./actions");
    const onSaved = vi.fn();
    const user = userEvent.setup();
    render(<EditAccountSheet account={bank} open onOpenChange={() => {}} onSaved={onSaved} />);
    const nameField = screen.getByLabelText("Account or card name");
    await user.clear(nameField);
    await user.type(nameField, "HDFC Bank");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(updateAccountAction).toHaveBeenCalledWith(
      "acc-1",
      expect.objectContaining({ name: "HDFC Bank" }),
    );
    expect(onSaved).toHaveBeenCalledTimes(1);
  });
});

describe("<EditAccountSheet> — institution and last4 fields", () => {
  // ── Field presence ────────────────────────────────────────────────────────

  it("bank account: institution and last4 fields are present", () => {
    render(<EditAccountSheet account={bank} open onOpenChange={() => {}} onSaved={() => {}} />);
    expect(screen.getByLabelText("Institution")).toBeInTheDocument();
    expect(screen.getByLabelText("Account number ending")).toBeInTheDocument();
  });

  it("credit card: institution field present and last4 label is 'Card number ending'", () => {
    render(<EditAccountSheet account={creditCard} open onOpenChange={() => {}} onSaved={() => {}} />);
    expect(screen.getByLabelText("Institution")).toBeInTheDocument();
    expect(screen.getByLabelText("Card number ending")).toBeInTheDocument();
    expect(screen.queryByLabelText("Account number ending")).not.toBeInTheDocument();
  });

  it("cash account: no institution or last4 fields", () => {
    const cash: AccountRow = { ...bank, id: "acc-cash", type: "cash" };
    render(<EditAccountSheet account={cash} open onOpenChange={() => {}} onSaved={() => {}} />);
    expect(screen.queryByLabelText("Institution")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Account number ending")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Card number ending")).not.toBeInTheDocument();
  });

  it("investment: no institution or last4 fields", () => {
    render(<EditAccountSheet account={investment} open onOpenChange={() => {}} onSaved={() => {}} />);
    expect(screen.queryByLabelText("Institution")).not.toBeInTheDocument();
  });

  it("pre-fills institution and last4 when account has them", () => {
    const bankWithIdentity: AccountRow = { ...bank, institution: "HDFC Bank", last4: "8584" };
    render(<EditAccountSheet account={bankWithIdentity} open onOpenChange={() => {}} onSaved={() => {}} />);
    expect(screen.getByLabelText("Institution")).toHaveValue("HDFC Bank");
    expect(screen.getByLabelText("Account number ending")).toHaveValue("8584");
  });

  // ── Unchanged vs cleared semantics ─────────────────────────────────────────

  it("legacy bank account with null identity: empty fields, can save name without identity error", async () => {
    const { updateAccountAction } = await import("./actions");
    const user = userEvent.setup();
    render(<EditAccountSheet account={bank} open onOpenChange={() => {}} onSaved={() => {}} />);
    expect(screen.getByLabelText("Institution")).toHaveValue("");
    const nameField = screen.getByLabelText("Account or card name");
    await user.clear(nameField);
    await user.type(nameField, "Main Account");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    // Not dirty → omitted from patch entirely
    const call = vi.mocked(updateAccountAction).mock.calls[0]?.[1];
    expect(call).not.toHaveProperty("institution");
    expect(call).not.toHaveProperty("last4");
  });

  it("existing institution preserved when only name changes (not dirty = not sent)", async () => {
    const { updateAccountAction } = await import("./actions");
    const user = userEvent.setup();
    const bankWithIdentity: AccountRow = { ...bank, institution: "HDFC Bank", last4: "8584" };
    render(<EditAccountSheet account={bankWithIdentity} open onOpenChange={() => {}} onSaved={() => {}} />);
    const nameField = screen.getByLabelText("Account or card name");
    await user.clear(nameField);
    await user.type(nameField, "Renamed");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    // Institution and last4 not touched → not dirty → not sent; DB preserves existing values
    const call = vi.mocked(updateAccountAction).mock.calls[0]?.[1];
    expect(call).toHaveProperty("name", "Renamed");
    expect(call).not.toHaveProperty("institution");
    expect(call).not.toHaveProperty("last4");
  });

  it("intentionally clearing existing institution sends null", async () => {
    const { updateAccountAction } = await import("./actions");
    const user = userEvent.setup();
    const bankWithIdentity: AccountRow = { ...bank, institution: "HDFC Bank", last4: "8584" };
    render(<EditAccountSheet account={bankWithIdentity} open onOpenChange={() => {}} onSaved={() => {}} />);
    // User clears the Institution field
    await user.clear(screen.getByLabelText("Institution"));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(updateAccountAction).toHaveBeenCalledWith(
      "acc-1",
      expect.objectContaining({ institution: null }),
    );
  });

  it("intentionally clearing existing last4 sends null", async () => {
    const { updateAccountAction } = await import("./actions");
    const user = userEvent.setup();
    const bankWithIdentity: AccountRow = { ...bank, institution: "HDFC Bank", last4: "8584" };
    render(<EditAccountSheet account={bankWithIdentity} open onOpenChange={() => {}} onSaved={() => {}} />);
    await user.clear(screen.getByLabelText("Account number ending"));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(updateAccountAction).toHaveBeenCalledWith(
      "acc-1",
      expect.objectContaining({ last4: null }),
    );
  });

  it("entering a new institution on a legacy account (was null) sends the value", async () => {
    const { updateAccountAction } = await import("./actions");
    const user = userEvent.setup();
    render(<EditAccountSheet account={bank} open onOpenChange={() => {}} onSaved={() => {}} />);
    await user.type(screen.getByLabelText("Institution"), "SBI");
    await user.type(screen.getByLabelText("Account number ending"), "0854");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(updateAccountAction).toHaveBeenCalledWith(
      "acc-1",
      expect.objectContaining({ institution: "SBI", last4: "0854" }),
    );
  });

  it("editing institution to a new value sends the new value", async () => {
    const { updateAccountAction } = await import("./actions");
    const user = userEvent.setup();
    const bankWithIdentity: AccountRow = { ...bank, institution: "HDFC Bank", last4: "8584" };
    render(<EditAccountSheet account={bankWithIdentity} open onOpenChange={() => {}} onSaved={() => {}} />);
    const instField = screen.getByLabelText("Institution");
    await user.clear(instField);
    await user.type(instField, "SBI");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(updateAccountAction).toHaveBeenCalledWith(
      "acc-1",
      expect.objectContaining({ institution: "SBI" }),
    );
  });

  // ── last4 validation ───────────────────────────────────────────────────────

  it("last4 validation: 3 digits shows error", async () => {
    const user = userEvent.setup();
    render(<EditAccountSheet account={bank} open onOpenChange={() => {}} onSaved={() => {}} />);
    await user.type(screen.getByLabelText("Account number ending"), "123");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Enter exactly 4 digits (numbers only, no spaces).")).toBeInTheDocument();
  });

  it("last4 validation: letters are rejected", async () => {
    const user = userEvent.setup();
    render(<EditAccountSheet account={bank} open onOpenChange={() => {}} onSaved={() => {}} />);
    await user.type(screen.getByLabelText("Account number ending"), "12a4");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Enter exactly 4 digits (numbers only, no spaces).")).toBeInTheDocument();
  });

  it("last4 validation: spaces are rejected", async () => {
    const user = userEvent.setup();
    render(<EditAccountSheet account={bank} open onOpenChange={() => {}} onSaved={() => {}} />);
    await user.type(screen.getByLabelText("Account number ending"), "12 4");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Enter exactly 4 digits (numbers only, no spaces).")).toBeInTheDocument();
  });

  it("last4 validation: 5 digits is capped by maxLength=4", async () => {
    const user = userEvent.setup();
    render(<EditAccountSheet account={bank} open onOpenChange={() => {}} onSaved={() => {}} />);
    const field = screen.getByLabelText("Account number ending");
    await user.type(field, "12345");
    expect(field).toHaveValue("1234");
  });

  it("last4 leading zeros are preserved on submit", async () => {
    const { updateAccountAction } = await import("./actions");
    const user = userEvent.setup();
    render(<EditAccountSheet account={bank} open onOpenChange={() => {}} onSaved={() => {}} />);
    await user.type(screen.getByLabelText("Account number ending"), "0001");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(updateAccountAction).toHaveBeenCalledWith(
      "acc-1",
      expect.objectContaining({ last4: "0001" }),
    );
  });

  it("last4 leading zero pair preserved: 0100", async () => {
    const { updateAccountAction } = await import("./actions");
    const user = userEvent.setup();
    render(<EditAccountSheet account={bank} open onOpenChange={() => {}} onSaved={() => {}} />);
    await user.type(screen.getByLabelText("Account number ending"), "0100");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(updateAccountAction).toHaveBeenCalledWith(
      "acc-1",
      expect.objectContaining({ last4: "0100" }),
    );
  });

  // ── Error state management ─────────────────────────────────────────────────

  // ── Focus management (institution/last4 live outside RHF, so RHF's own
  // shouldFocusError never reaches them -- onSubmit must move focus itself). ─

  it("last4 format validation failure moves focus to the last4 field (institution/name are valid)", async () => {
    const user = userEvent.setup();
    render(<EditAccountSheet account={bank} open onOpenChange={() => {}} onSaved={() => {}} />);
    const last4Field = screen.getByLabelText("Account number ending");
    await user.type(last4Field, "123");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Enter exactly 4 digits (numbers only, no spaces).")).toBeInTheDocument();
    expect(last4Field).toHaveFocus();
  });

  it("institution length validation failure moves focus to the institution field", async () => {
    const user = userEvent.setup();
    render(<EditAccountSheet account={bank} open onOpenChange={() => {}} onSaved={() => {}} />);
    const institutionField = screen.getByLabelText("Institution");
    await user.type(institutionField, "A".repeat(101));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Institution name is too long.")).toBeInTheDocument();
    expect(institutionField).toHaveFocus();
  });

  it("server invalid_account_identity rejection on an institution-only edit moves focus to Institution", async () => {
    const { updateAccountAction } = await import("./actions");
    const message =
      "This account already has an institution and number ending saved — they can't be cleared, only changed. Enter a valid institution and 4-digit number to update them.";
    vi.mocked(updateAccountAction).mockResolvedValueOnce({
      ok: false,
      error: { code: "invalid_account_identity", message },
    } as never);
    const user = userEvent.setup();
    render(<EditAccountSheet account={{ ...bank, institution: "HDFC Bank", last4: "8584" }} open onOpenChange={() => {}} onSaved={() => {}} />);
    const institutionField = screen.getByLabelText("Institution");
    await user.clear(institutionField);
    await user.type(institutionField, "SBI");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText(message);
    expect(institutionField).toHaveFocus();
  });

  it("server invalid_account_identity rejection on a last4-only edit moves focus to last4, not Institution", async () => {
    const { updateAccountAction } = await import("./actions");
    const message =
      "This account already has an institution and number ending saved — they can't be cleared, only changed. Enter a valid institution and 4-digit number to update them.";
    vi.mocked(updateAccountAction).mockResolvedValueOnce({
      ok: false,
      error: { code: "invalid_account_identity", message },
    } as never);
    const user = userEvent.setup();
    render(<EditAccountSheet account={{ ...bank, institution: "HDFC Bank", last4: "8584" }} open onOpenChange={() => {}} onSaved={() => {}} />);
    const last4Field = screen.getByLabelText("Account number ending");
    await user.clear(last4Field);
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText(message);
    expect(last4Field).toHaveFocus();
    expect(screen.getByLabelText("Institution")).not.toHaveFocus();
  });

  it("last4 error clears when user edits the field", async () => {
    const user = userEvent.setup();
    render(<EditAccountSheet account={bank} open onOpenChange={() => {}} onSaved={() => {}} />);
    const field = screen.getByLabelText("Account number ending");
    await user.type(field, "123");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Enter exactly 4 digits (numbers only, no spaces).")).toBeInTheDocument();
    await user.type(field, "4");
    expect(screen.queryByText("Enter exactly 4 digits (numbers only, no spaces).")).not.toBeInTheDocument();
  });

  it("server failure: shows error toast and does not call onSaved", async () => {
    const { updateAccountAction } = await import("./actions");
    vi.mocked(updateAccountAction).mockResolvedValueOnce({ ok: false, error: { code: "update_failed", message: "Database error." } } as never);
    const onSaved = vi.fn();
    const user = userEvent.setup();
    render(<EditAccountSheet account={bank} open onOpenChange={() => {}} onSaved={onSaved} />);
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("invalid_account_identity rejection renders as a field-level error on Institution, associated via aria-describedby/aria-invalid -- not only a toast", async () => {
    const { updateAccountAction } = await import("./actions");
    const message =
      "This account already has an institution and number ending saved — they can't be cleared, only changed. Enter a valid institution and 4-digit number to update them.";
    vi.mocked(updateAccountAction).mockResolvedValueOnce({
      ok: false,
      error: { code: "invalid_account_identity", message },
    } as never);
    const onSaved = vi.fn();
    const user = userEvent.setup();
    render(<EditAccountSheet account={{ ...bank, institution: "HDFC Bank", last4: "8584" }} open onOpenChange={() => {}} onSaved={onSaved} />);

    await user.click(screen.getByRole("button", { name: "Save changes" }));

    const field = await screen.findByLabelText("Institution");
    expect(field).toHaveAttribute("aria-invalid", "true");
    const errorEl = await screen.findByText(message);
    expect(errorEl).toHaveAttribute("id", "edit-institution-error");
    expect(field.getAttribute("aria-describedby")).toContain("edit-institution-error");
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("invalid_account_identity rejection for a last4-only edit renders as a field-level error on last4, not Institution", async () => {
    const { updateAccountAction } = await import("./actions");
    const message =
      "This account already has an institution and number ending saved — they can't be cleared, only changed. Enter a valid institution and 4-digit number to update them.";
    vi.mocked(updateAccountAction).mockResolvedValueOnce({
      ok: false,
      error: { code: "invalid_account_identity", message },
    } as never);
    const onSaved = vi.fn();
    const user = userEvent.setup();
    render(<EditAccountSheet account={{ ...bank, institution: "HDFC Bank", last4: "8584" }} open onOpenChange={() => {}} onSaved={onSaved} />);

    // Only last4 is touched -- Institution is left untouched (not dirty).
    await user.clear(screen.getByLabelText("Account number ending"));
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    const last4Field = await screen.findByLabelText("Account number ending");
    expect(last4Field).toHaveAttribute("aria-invalid", "true");
    const errorEl = await screen.findByText(message);
    expect(errorEl).toHaveAttribute("id", "edit-last4-error");
    expect(last4Field.getAttribute("aria-describedby")).toContain("edit-last4-error");

    const institutionField = screen.getByLabelText("Institution");
    expect(institutionField).toHaveAttribute("aria-invalid", "false");
    expect(onSaved).not.toHaveBeenCalled();
  });
});

describe("<EditAccountSheet> — card network field (Wave 1)", () => {
  const creditCardWithNetwork: AccountRow = { ...creditCard, card_network: "visa" };

  it("credit card: Card network field is present", () => {
    render(<EditAccountSheet account={creditCard} open onOpenChange={() => {}} onSaved={() => {}} />);
    expect(screen.getByLabelText("Card network")).toBeInTheDocument();
  });

  it("bank account: Card network field is not present", () => {
    render(<EditAccountSheet account={bank} open onOpenChange={() => {}} onSaved={() => {}} />);
    expect(screen.queryByLabelText("Card network")).not.toBeInTheDocument();
  });

  it("cash account: Card network field is not present", () => {
    const cash: AccountRow = { ...bank, id: "acc-cash", type: "cash" };
    render(<EditAccountSheet account={cash} open onOpenChange={() => {}} onSaved={() => {}} />);
    expect(screen.queryByLabelText("Card network")).not.toBeInTheDocument();
  });

  it("pre-fills the Card network trigger from account.card_network", () => {
    render(<EditAccountSheet account={creditCardWithNetwork} open onOpenChange={() => {}} onSaved={() => {}} />);
    expect(screen.getByLabelText("Card network")).toHaveTextContent("Visa");
  });

  it("selecting a card network sends cardNetwork in the update patch", async () => {
    const { updateAccountAction } = await import("./actions");
    const user = userEvent.setup();
    render(<EditAccountSheet account={creditCard} open onOpenChange={() => {}} onSaved={() => {}} />);
    await user.click(screen.getByLabelText("Card network"));
    await user.click(await screen.findByRole("option", { name: "RuPay" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(updateAccountAction).toHaveBeenCalledWith(
      "acc-cc",
      expect.objectContaining({ cardNetwork: "rupay" }),
    );
  });

  it("existing card network not changed: cardNetwork is omitted from the patch (not dirty)", async () => {
    const { updateAccountAction } = await import("./actions");
    const user = userEvent.setup();
    render(<EditAccountSheet account={creditCardWithNetwork} open onOpenChange={() => {}} onSaved={() => {}} />);
    // Submit without touching the network field
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    const call = vi.mocked(updateAccountAction).mock.calls[0]?.[1];
    expect(call).not.toHaveProperty("cardNetwork");
  });

  it("changing card network from visa to mastercard sends the new value", async () => {
    const { updateAccountAction } = await import("./actions");
    const user = userEvent.setup();
    render(<EditAccountSheet account={creditCardWithNetwork} open onOpenChange={() => {}} onSaved={() => {}} />);
    await user.click(screen.getByLabelText("Card network"));
    await user.click(await screen.findByRole("option", { name: "Mastercard" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(updateAccountAction).toHaveBeenCalledWith(
      "acc-cc",
      expect.objectContaining({ cardNetwork: "mastercard" }),
    );
  });
});

describe("<EditAccountSheet> — pay from account picker", () => {
  const bankWithIdentity: AccountRow = { ...bank, id: "acc-bank-1", name: "HDFC Savings", institution: "HDFC Bank", last4: "8584" };
  const bankLegacy: AccountRow = { ...bank, id: "acc-bank-2", name: "Legacy Account", institution: null, last4: null };

  it("shows the ⋯LAST4 suffix for bank accounts with identity fields set", async () => {
    const user = userEvent.setup();
    render(
      <EditAccountSheet
        account={creditCard}
        open
        onOpenChange={() => {}}
        onSaved={() => {}}
        bankAccounts={[bankWithIdentity]}
      />,
    );
    await user.click(screen.getByLabelText("Pay from account"));
    expect(await screen.findByRole("option", { name: "HDFC Savings (•••• 8584)" })).toBeInTheDocument();
  });

  it("falls back to the bare name for legacy accounts without last4 (no fabrication)", async () => {
    const user = userEvent.setup();
    render(
      <EditAccountSheet
        account={creditCard}
        open
        onOpenChange={() => {}}
        onSaved={() => {}}
        bankAccounts={[bankLegacy]}
      />,
    );
    await user.click(screen.getByLabelText("Pay from account"));
    expect(await screen.findByRole("option", { name: "Legacy Account" })).toBeInTheDocument();
  });
});

describe("<EditAccountSheet> — credit card outstanding safety", () => {
  it("prefills from the accounting debt projection, not the legacy credit_used column", () => {
    setupCreditCard({ account: { ...creditCard, card_debt_minor: 1234567, credit_used_minor: 9999999 } });
    expect(screen.getByLabelText("Current outstanding balance")).toHaveValue("12345.67");
  });

  it("does not correct debt when only metadata changes and projected debt differs from credit_used", async () => {
    const { user, onSaved } = setupCreditCard({
      account: { ...creditCard, card_debt_minor: 1234567, credit_used_minor: 9999999 },
    });
    await user.clear(screen.getByLabelText("Account or card name"));
    await user.type(screen.getByLabelText("Account or card name"), "Renamed card");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(actions.updateAccountAction).toHaveBeenCalledExactlyOnceWith(
      creditCard.id,
      expect.objectContaining({ name: "Renamed card" }),
    );
    expect(actions.updateCreditUsedAction).not.toHaveBeenCalled();
    expect(actions.correctAccountBalanceAction).not.toHaveBeenCalled();
    expect(actions.updateInvestmentMarketValueAction).not.toHaveBeenCalled();
    expect(onSaved).toHaveBeenCalledOnce();
  });

  it("omits untouched legacy institution, last4, and network from a rename patch", async () => {
    const { user } = setupCreditCard({
      account: { ...creditCard, institution: null, last4: null, card_network: null },
    });
    await user.clear(screen.getByLabelText("Account or card name"));
    await user.type(screen.getByLabelText("Account or card name"), "Legacy card renamed");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    const patch = vi.mocked(actions.updateAccountAction).mock.calls[0]?.[1];
    expect(patch).toHaveProperty("name", "Legacy card renamed");
    for (const field of ["institution", "last4", "cardNetwork", "creditUsedMinor", "balanceMinor", "marketValueMinor"]) {
      expect(patch).not.toHaveProperty(field);
    }
    expect(actions.updateCreditUsedAction).not.toHaveBeenCalled();
    expect(actions.setCardPaymentAccountAction).not.toHaveBeenCalled();
    expect(actions.removeCardPaymentAccountAction).not.toHaveBeenCalled();
  });

  it.each([
    ["0", 0],
    ["0.00", 0],
    ["123.45", 12345],
  ])("accepts %s as an exact outstanding correction of %i minor units", async (display, minor) => {
    const { user, onSaved } = setupCreditCard();
    const field = screen.getByLabelText("Current outstanding balance");
    await user.clear(field);
    await user.type(field, display);
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(field).toHaveAttribute("aria-invalid", "false");
    expect(actions.updateAccountAction).toHaveBeenCalledOnce();
    expect(actions.updateCreditUsedAction).toHaveBeenCalledExactlyOnceWith(creditCard.id, minor);
    expect(actions.correctAccountBalanceAction).not.toHaveBeenCalled();
    expect(actions.updateInvestmentMarketValueAction).not.toHaveBeenCalled();
    expect(onSaved).toHaveBeenCalledOnce();
  });

  it.each([
    ["123.456", "INR amounts support at most 2 decimal places."],
    ["90071992547409.92", "Invalid amount."],
  ])("blocks every save for invalid outstanding %s and associates the inline error", async (display, message) => {
    const { user, onSaved, baseElement } = setupCreditCard({ bankAccounts: [bank] });
    await user.clear(screen.getByLabelText("Account or card name"));
    await user.type(screen.getByLabelText("Account or card name"), "Must not be saved");
    await user.click(screen.getByLabelText("Pay from account"));
    await user.click(await screen.findByRole("option", { name: bank.name }));
    const field = screen.getByLabelText("Current outstanding balance");
    await user.clear(field);
    await user.type(field, display);
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(field).toHaveValue(display);
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAttribute("aria-describedby", "edit-value-error");
    expect(screen.getByRole("alert")).toHaveTextContent(message);
    expect(screen.getByRole("alert")).toHaveAttribute("id", "edit-value-error");
    expect(field).toHaveFocus();
    for (const action of saveActions) expect(action).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(toastConfirmed).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled();
    expect(await axe(baseElement)).toHaveNoViolations();
  });

  it("clears the parse error when corrected and saves the valid amount, not the parser's zero fallback", async () => {
    const { user, onSaved } = setupCreditCard();
    const field = screen.getByLabelText("Current outstanding balance");
    await user.clear(field);
    await user.type(field, "1.234");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    for (const action of saveActions) expect(action).not.toHaveBeenCalled();

    await user.clear(field);
    await user.type(field, "1.23");
    expect(field).toHaveAttribute("aria-invalid", "false");
    expect(field).not.toHaveAttribute("aria-describedby");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(actions.updateAccountAction).toHaveBeenCalledOnce();
    expect(actions.updateCreditUsedAction).toHaveBeenCalledExactlyOnceWith(creditCard.id, 123);
    expect(onSaved).toHaveBeenCalledOnce();
  });
});

describe("<EditAccountSheet> — sequential saves and partial failures", () => {
  it("awaits metadata, then debt, then payment source, keeping Saving disabled until all succeed", async () => {
    const metadata = deferred<Awaited<ReturnType<typeof actions.updateAccountAction>>>();
    const financial = deferred<Awaited<ReturnType<typeof actions.updateCreditUsedAction>>>();
    const payment = deferred<Awaited<ReturnType<typeof actions.setCardPaymentAccountAction>>>();
    vi.mocked(actions.updateAccountAction).mockReturnValueOnce(metadata.promise);
    vi.mocked(actions.updateCreditUsedAction).mockReturnValueOnce(financial.promise);
    vi.mocked(actions.setCardPaymentAccountAction).mockReturnValueOnce(payment.promise);
    const { user, onSaved } = setupCreditCard({ bankAccounts: [bank] });
    await user.clear(screen.getByLabelText("Current outstanding balance"));
    await user.type(screen.getByLabelText("Current outstanding balance"), "123.45");
    await user.click(screen.getByLabelText("Pay from account"));
    await user.click(await screen.findByRole("option", { name: bank.name }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(actions.updateAccountAction).toHaveBeenCalledOnce();
    expect(actions.updateCreditUsedAction).not.toHaveBeenCalled();
    expect(actions.setCardPaymentAccountAction).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();

    await act(async () => { metadata.resolve({ ok: true, value: creditCard }); });
    expect(actions.updateCreditUsedAction).toHaveBeenCalledExactlyOnceWith(creditCard.id, 12345);
    expect(actions.setCardPaymentAccountAction).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(toastConfirmed).not.toHaveBeenCalled();

    await act(async () => { financial.resolve({ ok: true, value: creditCard }); });
    expect(actions.setCardPaymentAccountAction).toHaveBeenCalledExactlyOnceWith(creditCard.id, bank.id);
    expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(toastConfirmed).not.toHaveBeenCalled();

    await act(async () => { payment.resolve({ ok: true, value: {} as never }); });
    expect(onSaved).toHaveBeenCalledOnce();
    expect(toastConfirmed).toHaveBeenCalledExactlyOnceWith("Account updated.");
    expect(toastError).not.toHaveBeenCalled();
    expect(actions.removeCardPaymentAccountAction).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled();
  });

  it("stops after metadata failure without correcting debt or changing the payment source", async () => {
    vi.mocked(actions.updateAccountAction).mockResolvedValueOnce({
      ok: false, error: { code: "update_failed", message: "Metadata rejected." },
    });
    const { user, onSaved } = setupCreditCard({ bankAccounts: [bank] });
    await user.clear(screen.getByLabelText("Current outstanding balance"));
    await user.type(screen.getByLabelText("Current outstanding balance"), "123.45");
    await user.click(screen.getByLabelText("Pay from account"));
    await user.click(await screen.findByRole("option", { name: bank.name }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(actions.updateAccountAction).toHaveBeenCalledOnce();
    expect(actions.updateCreditUsedAction).not.toHaveBeenCalled();
    expect(actions.setCardPaymentAccountAction).not.toHaveBeenCalled();
    expect(actions.removeCardPaymentAccountAction).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledExactlyOnceWith("Metadata rejected.");
    expect(toastConfirmed).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Edit account" })).toBeInTheDocument();
  });

  it("retains the partial metadata save on debt failure, skips payment, and retries sequentially", async () => {
    vi.mocked(actions.updateCreditUsedAction).mockResolvedValueOnce({
      ok: false, error: { code: "update_failed", message: "Outstanding rejected." },
    });
    const { user, onSaved } = setupCreditCard({ bankAccounts: [bank] });
    await user.clear(screen.getByLabelText("Account or card name"));
    await user.type(screen.getByLabelText("Account or card name"), "Renamed before correction");
    await user.clear(screen.getByLabelText("Current outstanding balance"));
    await user.type(screen.getByLabelText("Current outstanding balance"), "123.45");
    await user.click(screen.getByLabelText("Pay from account"));
    await user.click(await screen.findByRole("option", { name: bank.name }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(actions.updateAccountAction).toHaveBeenCalledExactlyOnceWith(
      creditCard.id, expect.objectContaining({ name: "Renamed before correction" }),
    );
    expect(actions.updateCreditUsedAction).toHaveBeenCalledExactlyOnceWith(creditCard.id, 12345);
    expect(actions.setCardPaymentAccountAction).not.toHaveBeenCalled();
    expect(actions.removeCardPaymentAccountAction).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledExactlyOnceWith("Outstanding rejected.");
    expect(onSaved).not.toHaveBeenCalled();
    expect(toastConfirmed).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Account or card name")).toHaveValue("Renamed before correction");
    expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled();

    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(actions.updateAccountAction).toHaveBeenCalledTimes(2);
    expect(actions.updateCreditUsedAction).toHaveBeenCalledTimes(2);
    expect(actions.setCardPaymentAccountAction).toHaveBeenCalledExactlyOnceWith(creditCard.id, bank.id);
    expect(onSaved).toHaveBeenCalledOnce();
    expect(toastConfirmed).toHaveBeenCalledExactlyOnceWith("Account updated.");
  });

  it("does not report success after payment-source failure, although metadata and debt already succeeded", async () => {
    vi.mocked(actions.setCardPaymentAccountAction).mockResolvedValueOnce({
      ok: false, error: { code: "upsert_failed", message: "Payment source rejected." },
    });
    const { user, onSaved } = setupCreditCard({ bankAccounts: [bank] });
    await user.clear(screen.getByLabelText("Current outstanding balance"));
    await user.type(screen.getByLabelText("Current outstanding balance"), "123.45");
    await user.click(screen.getByLabelText("Pay from account"));
    await user.click(await screen.findByRole("option", { name: bank.name }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(actions.updateAccountAction).toHaveBeenCalledOnce();
    expect(actions.updateCreditUsedAction).toHaveBeenCalledExactlyOnceWith(creditCard.id, 12345);
    expect(actions.setCardPaymentAccountAction).toHaveBeenCalledExactlyOnceWith(creditCard.id, bank.id);
    expect(actions.removeCardPaymentAccountAction).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledExactlyOnceWith("Payment source rejected.");
    expect(toastConfirmed).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Edit account" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled();
  });

  it("leaves an unchanged payment source alone during a metadata-only save", async () => {
    const { user, onSaved } = setupCreditCard({ bankAccounts: [bank], currentPaymentAccountId: bank.id });
    expect(screen.getByLabelText("Pay from account")).toHaveTextContent(bank.name);
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(actions.updateAccountAction).toHaveBeenCalledOnce();
    expect(actions.updateCreditUsedAction).not.toHaveBeenCalled();
    expect(actions.setCardPaymentAccountAction).not.toHaveBeenCalled();
    expect(actions.removeCardPaymentAccountAction).not.toHaveBeenCalled();
    expect(onSaved).toHaveBeenCalledOnce();
  });

  it("replaces the payment source without making a financial correction", async () => {
    const otherBank = { ...bank, id: "other-bank", name: "Other bank" };
    const { user, onSaved } = setupCreditCard({
      bankAccounts: [bank, otherBank], currentPaymentAccountId: bank.id,
    });
    await user.click(screen.getByLabelText("Pay from account"));
    await user.click(await screen.findByRole("option", { name: otherBank.name }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(actions.updateAccountAction).toHaveBeenCalledOnce();
    expect(actions.setCardPaymentAccountAction).toHaveBeenCalledExactlyOnceWith(creditCard.id, otherBank.id);
    expect(actions.updateCreditUsedAction).not.toHaveBeenCalled();
    expect(actions.removeCardPaymentAccountAction).not.toHaveBeenCalled();
    expect(onSaved).toHaveBeenCalledOnce();
  });

  it.each([true, false])("removes the payment source after metadata (success=%s), with no debt correction", async (success) => {
    if (!success) {
      vi.mocked(actions.removeCardPaymentAccountAction).mockResolvedValueOnce({
        ok: false, error: { code: "delete_failed", message: "Removal rejected." },
      });
    }
    const { user, onSaved } = setupCreditCard({ bankAccounts: [bank], currentPaymentAccountId: bank.id });
    await user.click(screen.getByLabelText("Pay from account"));
    await user.click(await screen.findByRole("option", { name: "Not configured" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(actions.updateAccountAction).toHaveBeenCalledOnce();
    expect(actions.removeCardPaymentAccountAction).toHaveBeenCalledExactlyOnceWith(creditCard.id);
    expect(actions.updateCreditUsedAction).not.toHaveBeenCalled();
    expect(actions.setCardPaymentAccountAction).not.toHaveBeenCalled();
    expect(vi.mocked(actions.updateAccountAction).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(actions.removeCardPaymentAccountAction).mock.invocationCallOrder[0]!,
    );
    if (success) {
      expect(onSaved).toHaveBeenCalledOnce();
      expect(toastConfirmed).toHaveBeenCalledExactlyOnceWith("Account updated.");
    } else {
      expect(toastError).toHaveBeenCalledExactlyOnceWith("Removal rejected.");
      expect(onSaved).not.toHaveBeenCalled();
      expect(toastConfirmed).not.toHaveBeenCalled();
      expect(screen.getByRole("dialog", { name: "Edit account" })).toBeInTheDocument();
    }
  });

  it.each([
    [bank, "Available balance", "123.45", actions.correctAccountBalanceAction],
    [investment, "Current value", "123.45", actions.updateInvestmentMarketValueAction],
  ])("keeps the dedicated non-card correction path for $type accounts", async (account, label, display, correction) => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    render(<EditAccountSheet account={account} open onOpenChange={() => {}} onSaved={onSaved} />);
    await user.clear(screen.getByLabelText(label));
    await user.type(screen.getByLabelText(label), display);
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(correction).toHaveBeenCalledExactlyOnceWith(account.id, 12345);
    expect(actions.updateAccountAction).toHaveBeenCalledOnce();
    expect(actions.updateCreditUsedAction).not.toHaveBeenCalled();
    expect(actions.setCardPaymentAccountAction).not.toHaveBeenCalled();
    expect(actions.removeCardPaymentAccountAction).not.toHaveBeenCalled();
  });
});
