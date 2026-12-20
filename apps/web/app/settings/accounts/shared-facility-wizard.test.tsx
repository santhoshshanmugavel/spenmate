import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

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

async function fillCards(user: ReturnType<typeof userEvent.setup>) {
  const names = screen.getAllByLabelText("Card name");
  const outs = screen.getAllByLabelText(/Opening outstanding/);
  await user.type(names[0]!, "HDFC Regalia");
  await user.type(outs[0]!, "20000");
  await user.type(names[1]!, "ICICI Sapphiro");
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
    const outs = screen.getAllByLabelText(/Opening outstanding/);
    await user.type(names[0]!, "HDFC Regalia");
    await user.type(outs[0]!, "9007199254740992"); // 2^53, above MAX_SAFE_INTEGER
    await user.type(names[1]!, "ICICI Sapphiro");
    await user.click(screen.getByRole("button", { name: "Next" }));
    // parseMoneyInput now rejects unsafe integers; the alert shows its "Invalid amount." message.
    expect(screen.getByRole("alert")).toHaveTextContent(/Invalid amount/);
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
    const payload = createMock.mock.calls[0]![0] as { cards: unknown[]; creditLimitMinor: number };
    expect(payload.creditLimitMinor).toBe(7500000);
    expect(payload.cards).toHaveLength(2);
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
});
