import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "jest-axe";
import type { AccountRow } from "@spencare/domain-application";

const createMock = vi.fn();
const setSourceMock = vi.fn();
vi.mock("./actions", () => ({
  createRelationshipWithNewCardsAction: (...a: unknown[]) => createMock(...a),
  setRelationshipPaymentSourceAction: (...a: unknown[]) => setSourceMock(...a),
}));

const { SharedFacilityWizard } = await import("./shared-facility-wizard.js");

async function fillDetails(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText("Facility name"), "IDFC FIRST Bank");
  await user.type(screen.getByLabelText(/Total shared credit limit/), "75000");
  await user.click(screen.getByRole("button", { name: "Next" }));
}

// Once a card field fails validation, the bottom banner loses both
// role="alert" and its verbatim message (replaced with a short generic
// line) so only the matching card's inline per-field error announces and
// displays the real text -- avoiding a duplicate screen-reader
// announcement AND a duplicate sentence on screen for sighted users.
// Array-level checks with no single field target (e.g. "Add at least two
// cards") keep the banner as the sole alert with its full message instead.
// This helper stays tolerant of either shape so it keeps working for both cases.
function expectSomeAlertToHaveText(text: string | RegExp) {
  const alerts = screen.getAllByRole("alert");
  const match = alerts.find((a) =>
    typeof text === "string" ? a.textContent?.includes(text) : text.test(a.textContent ?? ""),
  );
  expect(match).toBeTruthy();
}

async function fillCards(user: ReturnType<typeof userEvent.setup>) {
  const names = screen.getAllByLabelText("Card name");
  const institutions = screen.getAllByLabelText("Institution");
  const networks = screen.getAllByLabelText("Card network");
  const last4s = screen.getAllByLabelText("Card number ending");
  const outs = screen.getAllByLabelText(/Opening outstanding/);
  await user.type(names[0]!, "HDFC Regalia");
  await user.type(institutions[0]!, "HDFC Bank");
  await user.click(networks[0]!);
  await user.click(await screen.findByRole("option", { name: "Visa" }));
  await user.type(last4s[0]!, "1111");
  await user.type(outs[0]!, "20000");
  await user.type(names[1]!, "ICICI Sapphiro");
  await user.type(institutions[1]!, "ICICI Bank");
  await user.click(networks[1]!);
  await user.click(await screen.findByRole("option", { name: "Mastercard" }));
  await user.type(last4s[1]!, "2222");
  await user.type(outs[1]!, "15000");
  await user.click(screen.getByRole("button", { name: "Next" }));
}

describe("<SharedFacilityWizard>", () => {
  beforeEach(() => { createMock.mockReset(); setSourceMock.mockReset(); });

  it("requires a positive limit before advancing", async () => {
    const user = userEvent.setup();
    render(<SharedFacilityWizard paymentSourceAccounts={[]} onDone={() => {}} />);
    await user.type(screen.getByLabelText("Facility name"), "X");
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/greater than zero/i);
  });

  it("computes the review summary (₹75,000 limit, ₹35,000 outstanding)", async () => {
    const user = userEvent.setup();
    render(<SharedFacilityWizard paymentSourceAccounts={[]} onDone={() => {}} />);
    await fillDetails(user);
    await fillCards(user);
    expect(screen.getByText("₹75,000.00")).toBeInTheDocument();
    expect(screen.getByText("₹35,000.00")).toBeInTheDocument();
    expect(screen.getByText("₹40,000.00")).toBeInTheDocument();
    expect(screen.getByText("46.67%")).toBeInTheDocument();
  });

  it("rejects an opening outstanding above the safe-integer bound", async () => {
    const user = userEvent.setup();
    render(<SharedFacilityWizard paymentSourceAccounts={[]} onDone={() => {}} />);
    await fillDetails(user);
    const names = screen.getAllByLabelText("Card name");
    const institutions = screen.getAllByLabelText("Institution");
    const networks = screen.getAllByLabelText("Card network");
    const last4s = screen.getAllByLabelText("Card number ending");
    const outs = screen.getAllByLabelText(/Opening outstanding/);
    await user.type(names[0]!, "HDFC Regalia");
    await user.type(institutions[0]!, "HDFC Bank");
    await user.click(networks[0]!);
    await user.click(await screen.findByRole("option", { name: "Visa" }));
    await user.type(last4s[0]!, "1111");
    await user.type(outs[0]!, "9007199254740992"); // 2^53, above MAX_SAFE_INTEGER
    await user.type(names[1]!, "ICICI Sapphiro");
    await user.type(institutions[1]!, "ICICI Bank");
    await user.click(networks[1]!);
    await user.click(await screen.findByRole("option", { name: "Mastercard" }));
    await user.type(last4s[1]!, "2222");
    await user.click(screen.getByRole("button", { name: "Next" }));
    // parseMoneyInput now rejects unsafe integers; the alert shows its "Invalid amount." message.
    expectSomeAlertToHaveText(/Invalid amount/);
    // Exactly one role="alert" -- the banner is non-live since this is a
    // real per-field error, so there's no duplicate announcement.
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    // And the message itself isn't visibly duplicated (banner + inline) for sighted users.
    expect(screen.getAllByText('"HDFC Regalia": Invalid amount.')).toHaveLength(1);
  });

  it("warns explicitly when aggregate outstanding exceeds the shared limit without clamping", async () => {
    const user = userEvent.setup();
    render(<SharedFacilityWizard paymentSourceAccounts={[]} onDone={() => {}} />);
    await user.type(screen.getByLabelText("Facility name"), "Over Limit Facility");
    await user.type(screen.getByLabelText(/Total shared credit limit/), "10000");
    await user.click(screen.getByRole("button", { name: "Next" }));
    await fillCards(user); // 35000 outstanding vs 10000 limit
    expect(screen.getByText(/exceeds the shared limit/)).toBeInTheDocument();
    expect(screen.getByText("₹35,000.00")).toBeInTheDocument(); // full debt shown
    expect(screen.getByText("₹0.00")).toBeInTheDocument();      // available credit floored
  });

  it("adds and removes physical cards before save", async () => {
    const user = userEvent.setup();
    render(<SharedFacilityWizard paymentSourceAccounts={[]} onDone={() => {}} />);
    await fillDetails(user);
    await user.click(screen.getByRole("button", { name: /Add another card/ }));
    expect(screen.getByText("Card 3")).toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: /Remove card/ })[2]!);
    expect(screen.queryByText("Card 3")).not.toBeInTheDocument();
  });

  it("submits the facility with all cards and calls onDone", async () => {
    createMock.mockResolvedValue({ ok: true, id: "rel-1" });
    const onDone = vi.fn();
    const user = userEvent.setup();
    render(<SharedFacilityWizard paymentSourceAccounts={[]} onDone={onDone} />);
    await fillDetails(user);
    await fillCards(user);
    await user.click(screen.getByRole("button", { name: /Create facility/ }));
    expect(createMock).toHaveBeenCalledTimes(1);
    const payload = createMock.mock.calls[0]![0] as {
      cards: Array<{ name: string; institution: string; last4: string }>;
      creditLimitMinor: number;
    };
    expect(payload.creditLimitMinor).toBe(7500000);
    expect(payload.cards).toHaveLength(2);
    expect(payload.cards[0]).toMatchObject({ institution: "HDFC Bank", last4: "1111" });
    expect(payload.cards[1]).toMatchObject({ institution: "ICICI Bank", last4: "2222" });
    expect(onDone).toHaveBeenCalled();
  });

  it("prevents duplicate submission while pending", async () => {
    let resolve!: (v: unknown) => void;
    createMock.mockReturnValue(new Promise((r) => { resolve = r; }));
    const user = userEvent.setup();
    render(<SharedFacilityWizard paymentSourceAccounts={[]} onDone={() => {}} />);
    await fillDetails(user);
    await fillCards(user);
    const btn = screen.getByRole("button", { name: /Create facility/ });
    await user.click(btn);
    expect(createMock).toHaveBeenCalledTimes(1);
    const pending = await screen.findByRole("button", { name: /Creating/ });
    expect(pending).toBeDisabled();
    await user.click(pending);
    expect(createMock).toHaveBeenCalledTimes(1);
    resolve({ ok: true, id: "r" });
  });

  it("shows an error and keeps the wizard open when creation fails", async () => {
    createMock.mockResolvedValue({ ok: false, error: "cc_relationship_currency_mismatch" });
    const onDone = vi.fn();
    const user = userEvent.setup();
    render(<SharedFacilityWizard paymentSourceAccounts={[]} onDone={onDone} />);
    await fillDetails(user);
    await fillCards(user);
    await user.click(screen.getByRole("button", { name: /Create facility/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/currency_mismatch/);
    expect(onDone).not.toHaveBeenCalled();
  });

  it("renders an Institution and Card number ending field for every card", async () => {
    const user = userEvent.setup();
    render(<SharedFacilityWizard paymentSourceAccounts={[]} onDone={() => {}} />);
    await fillDetails(user);
    expect(screen.getAllByLabelText("Institution")).toHaveLength(2);
    expect(screen.getAllByLabelText("Card number ending")).toHaveLength(2);
  });

  it("blocks advancing from Cards when a card's institution is missing", async () => {
    const user = userEvent.setup();
    render(<SharedFacilityWizard paymentSourceAccounts={[]} onDone={() => {}} />);
    await fillDetails(user);
    const names = screen.getAllByLabelText("Card name");
    const last4s = screen.getAllByLabelText("Card number ending");
    const outs = screen.getAllByLabelText(/Opening outstanding/);
    await user.type(names[0]!, "HDFC Regalia");
    await user.type(last4s[0]!, "1111");
    await user.type(outs[0]!, "20000");
    await user.type(names[1]!, "ICICI Sapphiro");
    await user.click(screen.getByRole("button", { name: "Next" }));
    expectSomeAlertToHaveText('"HDFC Regalia": Enter the institution name.');
    // Exactly one role="alert" -- no duplicate announcement from the banner.
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    // And the message isn't visibly duplicated (banner + inline) for sighted users.
    expect(screen.getAllByText('"HDFC Regalia": Enter the institution name.')).toHaveLength(1);
    // The inline error is associated with Card 1's institution field specifically.
    const institutions = screen.getAllByLabelText("Institution");
    expect(institutions[0]).toHaveAttribute("aria-invalid", "true");
    expect(institutions[1]).not.toHaveAttribute("aria-invalid");
    expect(last4s[0]).not.toHaveAttribute("aria-invalid");
  });

  it("blocks advancing from Cards when a card's last4 is malformed", async () => {
    const user = userEvent.setup();
    render(<SharedFacilityWizard paymentSourceAccounts={[]} onDone={() => {}} />);
    await fillDetails(user);
    const names = screen.getAllByLabelText("Card name");
    const institutions = screen.getAllByLabelText("Institution");
    const last4s = screen.getAllByLabelText("Card number ending");
    const outs = screen.getAllByLabelText(/Opening outstanding/);
    await user.type(names[0]!, "HDFC Regalia");
    await user.type(institutions[0]!, "HDFC Bank");
    await user.type(last4s[0]!, "12"); // too short
    await user.type(outs[0]!, "20000");
    await user.type(names[1]!, "ICICI Sapphiro");
    await user.type(institutions[1]!, "ICICI Bank");
    await user.type(last4s[1]!, "2222");
    await user.click(screen.getByRole("button", { name: "Next" }));
    expectSomeAlertToHaveText('"HDFC Regalia": Enter exactly 4 digits (numbers only, no spaces).');
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getAllByText('"HDFC Regalia": Enter exactly 4 digits (numbers only, no spaces).')).toHaveLength(1);
    expect(last4s[0]).toHaveAttribute("aria-invalid", "true");
    expect(last4s[1]).not.toHaveAttribute("aria-invalid");
    expect(institutions[0]).not.toHaveAttribute("aria-invalid");
    expect(institutions[1]).not.toHaveAttribute("aria-invalid");
  });

  it("strips non-digit characters from last4 without converting to a number or dropping leading zeros", async () => {
    const user = userEvent.setup();
    render(<SharedFacilityWizard paymentSourceAccounts={[]} onDone={() => {}} />);
    await fillDetails(user);
    const last4s = screen.getAllByLabelText("Card number ending") as HTMLInputElement[];
    await user.type(last4s[0]!, "ab00c12d"); // letters interspersed, leading zero preserved
    expect(last4s[0]!.value).toBe("0012");
  });

  it("keeps a different institution/last4 per card and submits both correctly", async () => {
    createMock.mockResolvedValue({ ok: true, id: "rel-1" });
    const user = userEvent.setup();
    render(<SharedFacilityWizard paymentSourceAccounts={[]} onDone={() => {}} />);
    await fillDetails(user);
    await fillCards(user);
    await user.click(screen.getByRole("button", { name: /Create facility/ }));
    const payload = createMock.mock.calls[0]![0] as {
      cards: Array<{ name: string; institution: string; last4: string }>;
    };
    expect(payload.cards[0]).toMatchObject({ name: "HDFC Regalia", institution: "HDFC Bank", last4: "1111" });
    expect(payload.cards[1]).toMatchObject({ name: "ICICI Sapphiro", institution: "ICICI Bank", last4: "2222" });
  });

  it("keeps a card's valid institution/last4 intact after a validation failure on a different card", async () => {
    const user = userEvent.setup();
    render(<SharedFacilityWizard paymentSourceAccounts={[]} onDone={() => {}} />);
    await fillDetails(user);
    const names = screen.getAllByLabelText("Card name");
    const institutions = screen.getAllByLabelText("Institution") as HTMLInputElement[];
    const networks = screen.getAllByLabelText("Card network");
    const last4s = screen.getAllByLabelText("Card number ending") as HTMLInputElement[];
    const outs = screen.getAllByLabelText(/Opening outstanding/);
    await user.type(names[0]!, "HDFC Regalia");
    await user.type(institutions[0]!, "HDFC Bank");
    await user.click(networks[0]!);
    await user.click(await screen.findByRole("option", { name: "Visa" }));
    await user.type(last4s[0]!, "1111");
    await user.type(outs[0]!, "20000");
    await user.type(names[1]!, "ICICI Sapphiro");
    // Card 2's institution left empty on purpose, to trigger the error below.
    await user.click(networks[1]!);
    await user.click(await screen.findByRole("option", { name: "Mastercard" }));
    await user.type(last4s[1]!, "2222");
    await user.click(screen.getByRole("button", { name: "Next" }));
    expectSomeAlertToHaveText('"ICICI Sapphiro": Enter the institution name.');
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getAllByText('"ICICI Sapphiro": Enter the institution name.')).toHaveLength(1);
    // Card 1's already-entered fields must survive this failed validation.
    expect(institutions[0]!.value).toBe("HDFC Bank");
    expect(last4s[0]!.value).toBe("1111");
    // Only Card 2's institution field is flagged invalid -- Card 1 is untouched.
    expect(institutions[0]).not.toHaveAttribute("aria-invalid");
    expect(institutions[1]).toHaveAttribute("aria-invalid", "true");
    expect(last4s[0]).not.toHaveAttribute("aria-invalid");
    expect(last4s[1]).not.toHaveAttribute("aria-invalid");
  });

  it('does not render a "Same institution as Card 1" button on Card 1 itself', async () => {
    const user = userEvent.setup();
    render(<SharedFacilityWizard paymentSourceAccounts={[]} onDone={() => {}} />);
    await fillDetails(user);
    expect(screen.queryAllByRole("button", { name: /Same institution as Card 1/ })).toHaveLength(1);
  });

  it('disables "Same institution as Card 1" on Card 2 while Card 1\'s institution is empty', async () => {
    const user = userEvent.setup();
    render(<SharedFacilityWizard paymentSourceAccounts={[]} onDone={() => {}} />);
    await fillDetails(user);
    const copyButton = screen.getByRole("button", { name: /Same institution as Card 1/ });
    expect(copyButton).toBeDisabled();
  });

  it("marks every card's Institution and Card number ending as required for assistive tech", async () => {
    const user = userEvent.setup();
    render(<SharedFacilityWizard paymentSourceAccounts={[]} onDone={() => {}} />);
    await fillDetails(user);
    const institutions = screen.getAllByLabelText("Institution");
    const last4s = screen.getAllByLabelText("Card number ending");
    for (const field of [...institutions, ...last4s]) {
      expect(field).toBeRequired();
      expect(field).toHaveAttribute("aria-required", "true");
    }
  });

  it("shows a visible required asterisk next to each card's Institution and Card number ending label, without changing the label's own text", async () => {
    const user = userEvent.setup();
    render(<SharedFacilityWizard paymentSourceAccounts={[]} onDone={() => {}} />);
    await fillDetails(user);
    const institutionLabels = screen.getAllByText("Institution");
    const last4Labels = screen.getAllByText("Card number ending");
    for (const label of institutionLabels) {
      expect(label.textContent).toBe("Institution");
      expect(label.parentElement?.textContent).toBe("Institution*");
    }
    for (const label of last4Labels) {
      expect(label.textContent).toBe("Card number ending");
      expect(label.parentElement?.textContent).toBe("Card number ending*");
    }
  });

  it("does not mark the genuinely optional Statement day or Payment due day as required", async () => {
    const user = userEvent.setup();
    render(<SharedFacilityWizard paymentSourceAccounts={[]} onDone={() => {}} />);
    await fillDetails(user);
    expect(screen.getAllByText("Statement day")[0]!.textContent).toBe("Statement day");
    expect(screen.getAllByText("Payment due day")[0]!.textContent).toBe("Payment due day");
  });

  it('"Same institution as Card 1" meets the 44px touch-target minimum', async () => {
    const user = userEvent.setup();
    render(<SharedFacilityWizard paymentSourceAccounts={[]} onDone={() => {}} />);
    await fillDetails(user);
    const copyButton = screen.getByRole("button", { name: /Same institution as Card 1/ });
    expect(copyButton.className).toContain("min-h-11");
    expect(copyButton.className).toContain("min-w-11");
  });

  it('"Same institution as Card 1" explains why it is disabled via aria-describedby, for assistive tech', async () => {
    const user = userEvent.setup();
    render(<SharedFacilityWizard paymentSourceAccounts={[]} onDone={() => {}} />);
    await fillDetails(user);
    const copyButton = screen.getByRole("button", { name: /Same institution as Card 1/ });
    expect(copyButton).toBeDisabled();
    const describedById = copyButton.getAttribute("aria-describedby");
    expect(describedById).toBeTruthy();
    expect(document.getElementById(describedById!)).toHaveTextContent(/enter an institution for card 1 first/i);
  });

  it('"Same institution as Card 1" drops aria-describedby once enabled', async () => {
    const user = userEvent.setup();
    render(<SharedFacilityWizard paymentSourceAccounts={[]} onDone={() => {}} />);
    await fillDetails(user);
    const institutions = screen.getAllByLabelText("Institution") as HTMLInputElement[];
    await user.type(institutions[0]!, "HDFC Bank");
    const copyButton = screen.getByRole("button", { name: /Same institution as Card 1/ });
    expect(copyButton).toBeEnabled();
    expect(copyButton).not.toHaveAttribute("aria-describedby");
  });

  it('"Same institution as Card 1" copies the current value as a one-time copy, not a binding', async () => {
    const user = userEvent.setup();
    render(<SharedFacilityWizard paymentSourceAccounts={[]} onDone={() => {}} />);
    await fillDetails(user);
    const institutions = screen.getAllByLabelText("Institution") as HTMLInputElement[];
    await user.type(institutions[0]!, "HDFC Bank");
    const copyButton = screen.getByRole("button", { name: /Same institution as Card 1/ });
    expect(copyButton).toBeEnabled();
    await user.click(copyButton);
    expect(institutions[1]!.value).toBe("HDFC Bank");

    // Editing Card 1's institution afterward must not retroactively change
    // Card 2's already-copied value -- it's a one-shot copy, not a binding.
    await user.clear(institutions[0]!);
    await user.type(institutions[0]!, "ICICI Bank");
    expect(institutions[0]!.value).toBe("ICICI Bank");
    expect(institutions[1]!.value).toBe("HDFC Bank");
  });

  it("shows each card's institution and last4 as a secondary line under its name on the Review stage", async () => {
    const user = userEvent.setup();
    render(<SharedFacilityWizard paymentSourceAccounts={[]} onDone={() => {}} />);
    await fillDetails(user);
    await fillCards(user);
    expect(screen.getByText("HDFC Bank • ending 1111")).toBeInTheDocument();
    expect(screen.getByText("ICICI Bank • ending 2222")).toBeInTheDocument();
  });

  it("gives each card's Institution and Card number ending input a distinct accessible name including its card number (WCAG 2.5.3)", async () => {
    const user = userEvent.setup();
    render(<SharedFacilityWizard paymentSourceAccounts={[]} onDone={() => {}} />);
    await fillDetails(user);
    const institutions = screen.getAllByLabelText("Institution") as HTMLInputElement[];
    const last4s = screen.getAllByLabelText("Card number ending") as HTMLInputElement[];
    // aria-labelledby combines the fieldset legend with the field's own
    // visible label text, so "Institution" stays a verbatim substring (per
    // WCAG 2.5.3) while the full accessible name disambiguates by card.
    expect(institutions[0]).toHaveAccessibleName("Card 1 Institution");
    expect(institutions[1]).toHaveAccessibleName("Card 2 Institution");
    expect(last4s[0]).toHaveAccessibleName("Card 1 Card number ending");
    expect(last4s[1]).toHaveAccessibleName("Card 2 Card number ending");
  });

  it('disambiguates "Same institution as Card 1" by destination card when there are 3+ cards (WCAG 2.5.3)', async () => {
    const user = userEvent.setup();
    render(<SharedFacilityWizard paymentSourceAccounts={[]} onDone={() => {}} />);
    await fillDetails(user);
    await user.click(screen.getByRole("button", { name: /Add another card/ }));
    const copyButtons = screen.getAllByRole("button", { name: /Same institution as Card 1/ });
    expect(copyButtons).toHaveLength(2); // Card 2 and Card 3, never Card 1
    // Visible text stays a verbatim "Same institution as Card 1" prefix on both,
    // but the accessible name also names the destination card so a rotor/forms
    // list can tell them apart.
    expect(copyButtons[0]).toHaveAccessibleName("Same institution as Card 1, applied to Card 2");
    expect(copyButtons[1]).toHaveAccessibleName("Same institution as Card 1, applied to Card 3");
  });

  it("associates the Payment due day select with its inline error via aria-invalid/aria-describedby", async () => {
    const user = userEvent.setup();
    render(<SharedFacilityWizard paymentSourceAccounts={[]} onDone={() => {}} />);
    await fillDetails(user);
    const names = screen.getAllByLabelText("Card name");
    const institutions = screen.getAllByLabelText("Institution");
    const networks = screen.getAllByLabelText("Card network");
    const last4s = screen.getAllByLabelText("Card number ending");
    const outs = screen.getAllByLabelText(/Opening outstanding/);
    await user.type(names[0]!, "HDFC Regalia");
    await user.type(institutions[0]!, "HDFC Bank");
    await user.click(networks[0]!);
    await user.click(await screen.findByRole("option", { name: "Visa" }));
    await user.type(last4s[0]!, "1111");
    await user.type(outs[0]!, "20000");
    await user.type(names[1]!, "ICICI Sapphiro");
    await user.type(institutions[1]!, "ICICI Bank");
    await user.click(networks[1]!);
    await user.click(await screen.findByRole("option", { name: "Mastercard" }));
    await user.type(last4s[1]!, "2222");
    await user.type(outs[1]!, "15000");

    // Card 1: statement close 28th, due 5th, same calendar month -- an
    // invalid combination (due date falls at/before statement close).
    await user.click(screen.getAllByLabelText("Statement day")[0]!);
    await user.click(await screen.findByRole("option", { name: "28th" }));
    await user.click(screen.getAllByLabelText("Payment due day")[0]!);
    await user.click(await screen.findByRole("option", { name: "5th" }));
    await user.click(screen.getAllByLabelText("Payment due relationship")[0]!);
    await user.click(await screen.findByRole("option", { name: "Same calendar month" }));

    await user.click(screen.getByRole("button", { name: "Next" }));

    expect(screen.getByRole("alert")).toHaveTextContent(/cannot follow its statement close/);
    const dueDaySelect = screen.getAllByLabelText("Payment due day")[0]!;
    expect(dueDaySelect).toHaveAttribute("aria-invalid", "true");
    expect(dueDaySelect).toHaveAttribute("aria-describedby");
  });

  it("has no axe violations on the Cards stage", async () => {
    const user = userEvent.setup();
    const { container } = render(<SharedFacilityWizard paymentSourceAccounts={[]} onDone={() => {}} />);
    await fillDetails(user);
    expect(await axe(container)).toHaveNoViolations();
  });

  it("has no axe violations on the Cards stage with a field error visible", async () => {
    const user = userEvent.setup();
    const { container } = render(<SharedFacilityWizard paymentSourceAccounts={[]} onDone={() => {}} />);
    await fillDetails(user);
    const names = screen.getAllByLabelText("Card name");
    const last4s = screen.getAllByLabelText("Card number ending");
    const outs = screen.getAllByLabelText(/Opening outstanding/);
    await user.type(names[0]!, "HDFC Regalia");
    await user.type(last4s[0]!, "1111");
    await user.type(outs[0]!, "20000");
    await user.type(names[1]!, "ICICI Sapphiro");
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe("<SharedFacilityWizard> — default payment source picker", () => {
  const baseAccount: AccountRow = {
    id: "acc-bank-1",
    user_id: "u1",
    type: "bank",
    name: "HDFC Savings",
    currency: "INR",
    balance_minor: 0,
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

  it("shows the ⋯LAST4 suffix for eligible payment source accounts", async () => {
    const user = userEvent.setup();
    render(<SharedFacilityWizard paymentSourceAccounts={[baseAccount]} onDone={() => {}} />);
    await user.click(screen.getByLabelText("Default payment source"));
    expect(await screen.findByRole("option", { name: "HDFC Savings (•••• 8584)" })).toBeInTheDocument();
  });

  it("falls back to the bare name for a legacy payment source account without last4", async () => {
    const user = userEvent.setup();
    const legacyAccount: AccountRow = { ...baseAccount, id: "acc-bank-2", name: "Legacy Account", institution: null, last4: null };
    render(<SharedFacilityWizard paymentSourceAccounts={[legacyAccount]} onDone={() => {}} />);
    await user.click(screen.getByLabelText("Default payment source"));
    expect(await screen.findByRole("option", { name: "Legacy Account" })).toBeInTheDocument();
  });
});
