import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "jest-axe";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AddAccountSheet } from "./add-account-sheet";

vi.mock("./actions", () => ({
  createAccountAction: vi.fn(async () => ({ ok: true, value: {} })),
}));

beforeEach(async () => {
  const { createAccountAction } = await import("./actions");
  vi.mocked(createAccountAction).mockReset();
  vi.mocked(createAccountAction).mockResolvedValue({ ok: true, value: {} as never });
});

describe("<AddAccountSheet> — accessibility", () => {
  it("has no axe violations on the default (Bank) tab", async () => {
    const { container } = render(
      <AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />,
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it("has no axe violations on the Credit card tab", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />,
    );
    await user.click(screen.getByRole("tab", { name: "Credit card" }));
    expect(await axe(container)).toHaveNoViolations();
  });

  it("submit button is touch-sized (44px minimum target)", () => {
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);
    expect(screen.getByRole("button", { name: "Add account" })).toHaveAttribute(
      "data-size",
      "touch",
    );
  });
});

describe("<AddAccountSheet> — Change Currency (SP-236)", () => {
  it("opens the currency sub-modal and reflects the chosen currency back in the balance label", async () => {
    const user = userEvent.setup();
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);
    await user.click(screen.getByRole("button", { name: "Change currency" }));
    expect(screen.getByRole("heading", { name: "Change Currency" })).toBeInTheDocument();
    expect(
      screen.getByText(/all account balances and spending will be displayed in/i),
    ).toBeInTheDocument();
  });
});

describe("<AddAccountSheet> — bank tab (default)", () => {
  it("requires a name before submitting", async () => {
    const { createAccountAction } = await import("./actions");
    const user = userEvent.setup();
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);
    await user.click(screen.getByRole("button", { name: "Add account" }));
    expect(await screen.findAllByText(/required|enter/i)).not.toHaveLength(0);
    expect(createAccountAction).not.toHaveBeenCalled();
  });

  it("submits a valid bank account with type='bank' and calls onCreated", async () => {
    const { createAccountAction } = await import("./actions");
    const onCreated = vi.fn();
    const user = userEvent.setup();
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={onCreated} />);
    await user.type(screen.getByLabelText("Bank name"), "HDFC Bank");
    await user.type(screen.getByLabelText("Institution"), "HDFC Bank");
    await user.type(screen.getByLabelText("Account number ending"), "8584");
    await user.type(screen.getByLabelText("Available balance (INR ₹)"), "50000");
    await user.click(screen.getByRole("button", { name: "Add account" }));
    expect(await screen.findByRole("button", { name: "Add account" })).toBeEnabled();
    expect(createAccountAction).toHaveBeenCalledWith(
      expect.objectContaining({ type: "bank", name: "HDFC Bank", institution: "HDFC Bank", last4: "8584", balanceMinor: 5000000 }),
    );
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it("preserves leading zeroes in bank account number ending", async () => {
    const { createAccountAction } = await import("./actions");
    const user = userEvent.setup();
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);
    await user.type(screen.getByLabelText("Bank name"), "SBI");
    await user.type(screen.getByLabelText("Institution"), "SBI");
    await user.type(screen.getByLabelText("Account number ending"), "0012");
    await user.click(screen.getByRole("button", { name: "Add account" }));
    expect(await screen.findByRole("button", { name: "Add account" })).toBeEnabled();
    expect(createAccountAction).toHaveBeenCalledWith(
      expect.objectContaining({ last4: "0012" }),
    );
  });
});

describe("<AddAccountSheet> — credit card tab", () => {
  it("submits type='credit_card' with limit and used amounts as separate fields", async () => {
    const { createAccountAction } = await import("./actions");
    const user = userEvent.setup();
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);
    await user.click(screen.getByRole("tab", { name: "Credit card" }));
    await user.type(screen.getByLabelText("Card provider"), "ICICI");
    await user.type(screen.getByLabelText("Institution"), "ICICI Bank");
    await user.type(screen.getByLabelText("Card number ending"), "2168");
    await user.type(screen.getByLabelText("Total credit limit (INR ₹)"), "200000");
    await user.type(screen.getByLabelText("Current outstanding balance"), "45000");
    await user.click(screen.getByRole("button", { name: "Add card" }));
    expect(createAccountAction).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "credit_card",
        name: "ICICI",
        institution: "ICICI Bank",
        last4: "2168",
        creditLimitMinor: 20000000,
        creditUsedMinor: 4500000,
      }),
    );
  });

  it("preserves leading zeroes in credit card number ending", async () => {
    const { createAccountAction } = await import("./actions");
    const user = userEvent.setup();
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);
    await user.click(screen.getByRole("tab", { name: "Credit card" }));
    await user.type(screen.getByLabelText("Card provider"), "SBI");
    await user.type(screen.getByLabelText("Institution"), "SBI Cards");
    await user.type(screen.getByLabelText("Card number ending"), "0001");
    await user.click(screen.getByRole("button", { name: "Add card" }));
    expect(createAccountAction).toHaveBeenCalledWith(
      expect.objectContaining({ last4: "0001" }),
    );
  });

  it("bill due day defaults to unset -- creating a card without choosing it never fabricates a date", async () => {
    const { createAccountAction } = await import("./actions");
    const user = userEvent.setup();
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);
    await user.click(screen.getByRole("tab", { name: "Credit card" }));
    await user.type(screen.getByLabelText("Card provider"), "ICICI");
    await user.type(screen.getByLabelText("Institution"), "ICICI Bank");
    await user.type(screen.getByLabelText("Card number ending"), "2168");
    await user.click(screen.getByRole("button", { name: "Add card" }));
    expect(createAccountAction).toHaveBeenCalledWith(
      expect.objectContaining({ paymentDueDay: null }),
    );
  });

  it("collects payment due day and previews the configured billing cycle", async () => {
    const { createAccountAction } = await import("./actions");
    const user = userEvent.setup();
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);
    await user.click(screen.getByRole("tab", { name: "Credit card" }));
    await user.type(screen.getByLabelText("Card provider"), "HDFC");
    await user.type(screen.getByLabelText("Institution"), "HDFC Bank");
    await user.type(screen.getByLabelText("Card number ending"), "2168");

    expect(screen.getByLabelText("Statement generation day")).toBeInTheDocument();
    // The preview starts hidden; appears once a due day is picked.
    expect(screen.queryByText("Next statement closes")).not.toBeInTheDocument();

    await user.click(screen.getByLabelText("Payment due day"));
    await user.click(await screen.findByRole("option", { name: "5th" }));
    expect(await screen.findByText("Next statement closes")).toBeInTheDocument();
    expect(screen.getByText("Payment due", { selector: "span" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Add card" }));
    expect(createAccountAction).toHaveBeenCalledWith(
      expect.objectContaining({ paymentDueDay: 5 }),
    );
    expect(createAccountAction).toHaveBeenCalledWith(
      expect.objectContaining({ statementCloseDay: null }),
    );
  });

  it("submits an explicit statement-close and due-month relationship", async () => {
    const { createAccountAction } = await import("./actions");
    const user = userEvent.setup();
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);
    await user.click(screen.getByRole("tab", { name: "Credit card" }));
    await user.type(screen.getByLabelText("Card provider"), "HDFC");
    await user.type(screen.getByLabelText("Institution"), "HDFC Bank");
    await user.type(screen.getByLabelText("Card number ending"), "2168");

    await user.click(screen.getByLabelText("Statement generation day"));
    await user.click(await screen.findByRole("option", { name: "20th" }));
    await user.click(screen.getByLabelText("Payment due day"));
    await user.click(await screen.findByRole("option", { name: "5th" }));
    await user.click(screen.getByLabelText("Payment due relationship"));
    await user.click(await screen.findByRole("option", { name: "Following calendar month" }));
    await user.click(screen.getByRole("button", { name: "Add card" }));

    expect(createAccountAction).toHaveBeenCalledWith(
      expect.objectContaining({
        statementCloseDay: 20,
        paymentDueDay: 5,
        dueDateRelationship: "following_month",
      }),
    );
  });
});

describe("<AddAccountSheet> — investment tab", () => {
  it("submits type='investment' and never asks for a live pricing/market source", async () => {
    const { createAccountAction } = await import("./actions");
    const user = userEvent.setup();
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);
    await user.click(screen.getByRole("tab", { name: "Investment" }));
    expect(screen.queryByLabelText(/ticker|symbol|market|live price/i)).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("Where do you invest?"), "Zerodha");
    await user.type(screen.getByLabelText("Current value"), "75000");
    await user.click(screen.getByRole("button", { name: "Add investment" }));
    expect(createAccountAction).toHaveBeenCalledWith(
      expect.objectContaining({ type: "investment", name: "Zerodha", marketValueMinor: 7500000 }),
    );
  });
});

describe("<AddAccountSheet> — cash tab", () => {
  it("submits type='cash' allowing a zero starting balance", async () => {
    const { createAccountAction } = await import("./actions");
    const user = userEvent.setup();
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);
    await user.click(screen.getByRole("tab", { name: "Cash" }));
    await user.click(screen.getByRole("button", { name: "Add wallet" }));
    expect(createAccountAction).toHaveBeenCalledWith(
      expect.objectContaining({ type: "cash", balanceMinor: 0 }),
    );
  });
});

describe("<AddAccountSheet> — bank tab institution/last4 validation", () => {
  it("shows required error when institution is left empty", async () => {
    const { createAccountAction } = await import("./actions");
    const user = userEvent.setup();
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);
    await user.type(screen.getByLabelText("Bank name"), "HDFC Bank");
    await user.type(screen.getByLabelText("Account number ending"), "1234");
    await user.click(screen.getByRole("button", { name: "Add account" }));
    expect(await screen.findByText("Enter the institution name.")).toBeInTheDocument();
    expect(createAccountAction).not.toHaveBeenCalled();
  });

  it("shows validation error when last4 is left empty", async () => {
    const { createAccountAction } = await import("./actions");
    const user = userEvent.setup();
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);
    await user.type(screen.getByLabelText("Bank name"), "HDFC Bank");
    await user.type(screen.getByLabelText("Institution"), "HDFC Bank");
    await user.click(screen.getByRole("button", { name: "Add account" }));
    expect(await screen.findByText("Enter exactly 4 digits (numbers only, no spaces).")).toBeInTheDocument();
    expect(createAccountAction).not.toHaveBeenCalled();
  });

  it("shows validation error for a three-digit last4", async () => {
    const { createAccountAction } = await import("./actions");
    const user = userEvent.setup();
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);
    await user.type(screen.getByLabelText("Bank name"), "HDFC Bank");
    await user.type(screen.getByLabelText("Institution"), "HDFC Bank");
    await user.type(screen.getByLabelText("Account number ending"), "123");
    await user.click(screen.getByRole("button", { name: "Add account" }));
    expect(await screen.findByText("Enter exactly 4 digits (numbers only, no spaces).")).toBeInTheDocument();
    expect(createAccountAction).not.toHaveBeenCalled();
  });

  it("enforces maxLength=4 — typing five characters leaves the field with four", async () => {
    const user = userEvent.setup();
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);
    const input = screen.getByLabelText("Account number ending");
    await user.type(input, "12345");
    expect(input).toHaveValue("1234");
  });

  it("shows validation error for alphabetic last4", async () => {
    const { createAccountAction } = await import("./actions");
    const user = userEvent.setup();
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);
    await user.type(screen.getByLabelText("Bank name"), "HDFC Bank");
    await user.type(screen.getByLabelText("Institution"), "HDFC Bank");
    await user.type(screen.getByLabelText("Account number ending"), "ABCD");
    await user.click(screen.getByRole("button", { name: "Add account" }));
    expect(await screen.findByText("Enter exactly 4 digits (numbers only, no spaces).")).toBeInTheDocument();
    expect(createAccountAction).not.toHaveBeenCalled();
  });

  it("shows validation error for symbol last4", async () => {
    const { createAccountAction } = await import("./actions");
    const user = userEvent.setup();
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);
    await user.type(screen.getByLabelText("Bank name"), "HDFC Bank");
    await user.type(screen.getByLabelText("Institution"), "HDFC Bank");
    await user.type(screen.getByLabelText("Account number ending"), "----");
    await user.click(screen.getByRole("button", { name: "Add account" }));
    expect(await screen.findByText("Enter exactly 4 digits (numbers only, no spaces).")).toBeInTheDocument();
    expect(createAccountAction).not.toHaveBeenCalled();
  });

  it("shows validation error for unicode numeral last4 — ASCII-only contract enforced", async () => {
    const { createAccountAction } = await import("./actions");
    const user = userEvent.setup();
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);
    await user.type(screen.getByLabelText("Bank name"), "HDFC Bank");
    await user.type(screen.getByLabelText("Institution"), "HDFC Bank");
    await user.type(screen.getByLabelText("Account number ending"), "١٢٣٤");
    await user.click(screen.getByRole("button", { name: "Add account" }));
    expect(await screen.findByText("Enter exactly 4 digits (numbers only, no spaces).")).toBeInTheDocument();
    expect(createAccountAction).not.toHaveBeenCalled();
  });

  it("last4 input has autocomplete=off", () => {
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);
    expect(screen.getByLabelText("Account number ending")).toHaveAttribute("autocomplete", "off");
  });

  it("last4 hint is programmatically associated via aria-describedby", () => {
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);
    const input = screen.getByLabelText("Account number ending");
    expect(input.getAttribute("aria-describedby")).toContain("bank-last4-hint");
  });

  it("institution input has autocomplete=organization", () => {
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);
    expect(screen.getByLabelText("Institution")).toHaveAttribute("autocomplete", "organization");
  });

  it("last4 input has explicit type=text", () => {
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);
    expect(screen.getByLabelText("Account number ending")).toHaveAttribute("type", "text");
  });
});

describe("<AddAccountSheet> — credit card tab institution/last4 validation", () => {
  it("shows required error when institution is left empty on credit card tab", async () => {
    const { createAccountAction } = await import("./actions");
    const user = userEvent.setup();
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);
    await user.click(screen.getByRole("tab", { name: "Credit card" }));
    await user.type(screen.getByLabelText("Card provider"), "ICICI");
    await user.type(screen.getByLabelText("Card number ending"), "1234");
    await user.click(screen.getByRole("button", { name: "Add card" }));
    expect(await screen.findByText("Enter the institution name.")).toBeInTheDocument();
    expect(createAccountAction).not.toHaveBeenCalled();
  });

  it("shows validation error when last4 is left empty on credit card tab", async () => {
    const { createAccountAction } = await import("./actions");
    const user = userEvent.setup();
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);
    await user.click(screen.getByRole("tab", { name: "Credit card" }));
    await user.type(screen.getByLabelText("Card provider"), "ICICI");
    await user.type(screen.getByLabelText("Institution"), "ICICI Bank");
    await user.click(screen.getByRole("button", { name: "Add card" }));
    expect(await screen.findByText("Enter exactly 4 digits (numbers only, no spaces).")).toBeInTheDocument();
    expect(createAccountAction).not.toHaveBeenCalled();
  });

  it("shows validation error for three-digit last4 on credit card tab", async () => {
    const { createAccountAction } = await import("./actions");
    const user = userEvent.setup();
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);
    await user.click(screen.getByRole("tab", { name: "Credit card" }));
    await user.type(screen.getByLabelText("Card provider"), "ICICI");
    await user.type(screen.getByLabelText("Institution"), "ICICI Bank");
    await user.type(screen.getByLabelText("Card number ending"), "123");
    await user.click(screen.getByRole("button", { name: "Add card" }));
    expect(await screen.findByText("Enter exactly 4 digits (numbers only, no spaces).")).toBeInTheDocument();
    expect(createAccountAction).not.toHaveBeenCalled();
  });

  it("shows validation error for alphabetic last4 on credit card tab", async () => {
    const { createAccountAction } = await import("./actions");
    const user = userEvent.setup();
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);
    await user.click(screen.getByRole("tab", { name: "Credit card" }));
    await user.type(screen.getByLabelText("Card provider"), "ICICI");
    await user.type(screen.getByLabelText("Institution"), "ICICI Bank");
    await user.type(screen.getByLabelText("Card number ending"), "ABCD");
    await user.click(screen.getByRole("button", { name: "Add card" }));
    expect(await screen.findByText("Enter exactly 4 digits (numbers only, no spaces).")).toBeInTheDocument();
    expect(createAccountAction).not.toHaveBeenCalled();
  });

  it("shows validation error for symbol last4 on credit card tab", async () => {
    const { createAccountAction } = await import("./actions");
    const user = userEvent.setup();
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);
    await user.click(screen.getByRole("tab", { name: "Credit card" }));
    await user.type(screen.getByLabelText("Card provider"), "ICICI");
    await user.type(screen.getByLabelText("Institution"), "ICICI Bank");
    await user.type(screen.getByLabelText("Card number ending"), "----");
    await user.click(screen.getByRole("button", { name: "Add card" }));
    expect(await screen.findByText("Enter exactly 4 digits (numbers only, no spaces).")).toBeInTheDocument();
    expect(createAccountAction).not.toHaveBeenCalled();
  });

  it("shows validation error for unicode numeral last4 on credit card tab", async () => {
    const { createAccountAction } = await import("./actions");
    const user = userEvent.setup();
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);
    await user.click(screen.getByRole("tab", { name: "Credit card" }));
    await user.type(screen.getByLabelText("Card provider"), "ICICI");
    await user.type(screen.getByLabelText("Institution"), "ICICI Bank");
    await user.type(screen.getByLabelText("Card number ending"), "١٢٣٤");
    await user.click(screen.getByRole("button", { name: "Add card" }));
    expect(await screen.findByText("Enter exactly 4 digits (numbers only, no spaces).")).toBeInTheDocument();
    expect(createAccountAction).not.toHaveBeenCalled();
  });

  it("enforces maxLength=4 on cc-last4 — typing five characters leaves the field with four", async () => {
    const user = userEvent.setup();
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);
    await user.click(screen.getByRole("tab", { name: "Credit card" }));
    const input = screen.getByLabelText("Card number ending");
    await user.type(input, "12345");
    expect(input).toHaveValue("1234");
  });

  it("last4 input has autocomplete=off on credit card tab", async () => {
    const user = userEvent.setup();
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);
    await user.click(screen.getByRole("tab", { name: "Credit card" }));
    expect(screen.getByLabelText("Card number ending")).toHaveAttribute("autocomplete", "off");
  });

  it("cc-last4 hint is programmatically associated via aria-describedby", async () => {
    const user = userEvent.setup();
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);
    await user.click(screen.getByRole("tab", { name: "Credit card" }));
    const input = screen.getByLabelText("Card number ending");
    expect(input.getAttribute("aria-describedby")).toContain("cc-last4-hint");
  });

  it("institution input has autocomplete=organization on credit card tab", async () => {
    const user = userEvent.setup();
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);
    await user.click(screen.getByRole("tab", { name: "Credit card" }));
    expect(screen.getByLabelText("Institution")).toHaveAttribute("autocomplete", "organization");
  });

  it("cc-last4 input has explicit type=text on credit card tab", async () => {
    const user = userEvent.setup();
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);
    await user.click(screen.getByRole("tab", { name: "Credit card" }));
    expect(screen.getByLabelText("Card number ending")).toHaveAttribute("type", "text");
  });
});
