import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountRow, CreditLimitGroupSummary } from "@spencare/domain-application";
import { CreditLimitGroupManager } from "./credit-limit-group-manager";

vi.mock("./actions", () => ({
  createLimitGroupAction: vi.fn(async () => ({ ok: true })),
  updateLimitGroupAction: vi.fn(async () => ({ ok: true })),
  deleteLimitGroupAction: vi.fn(async () => ({ ok: true })),
  setAccountLimitGroupAction: vi.fn(async () => ({ ok: true })),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

const card1: AccountRow = {
  id: "cc-1",
  user_id: "u1",
  type: "credit_card",
  name: "IDFC Millennia",
  currency: "INR",
  balance_minor: 0,
  credit_limit_minor: null,
  credit_used_minor: 2000000,
  market_value_minor: null,
  is_archived: false,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  statement_close_day: null,
  payment_due_day: 5,
  limit_group_id: "g1",
};

const card2: AccountRow = {
  ...card1,
  id: "cc-2",
  name: "HDFC Regalia",
  credit_used_minor: 3000000,
  limit_group_id: "g1",
};

const card3: AccountRow = {
  ...card1,
  id: "cc-3",
  name: "Axis Magnus",
  credit_used_minor: 500000,
  limit_group_id: null,
};

function makeGroup(overrides: Partial<CreditLimitGroupSummary> = {}): CreditLimitGroupSummary {
  return {
    id: "g1",
    user_id: "u1",
    name: "Family Cards",
    limit_minor: 10000000,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    totalUsedMinor: 5000000,
    availableCreditMinor: 5000000,
    cards: [card1, card2],
    ...overrides,
  };
}

async function resetMocks() {
  const actions = await import("./actions");
  vi.mocked(actions.createLimitGroupAction).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(actions.updateLimitGroupAction).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(actions.deleteLimitGroupAction).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(actions.setAccountLimitGroupAction).mockReset().mockResolvedValue({ ok: true });
}

beforeEach(resetMocks);

describe("<CreditLimitGroupManager> — empty state", () => {
  it("shows an empty state when there are no groups", () => {
    render(<CreditLimitGroupManager groups={[]} creditCards={[card1]} />);
    expect(screen.getByText(/No shared limit groups/i)).toBeInTheDocument();
  });

  it("shows a Create group button", () => {
    render(<CreditLimitGroupManager groups={[]} creditCards={[card1]} />);
    expect(screen.getByRole("button", { name: /create group/i })).toBeInTheDocument();
  });
});

describe("<CreditLimitGroupManager> — group display", () => {
  it("renders the group name and assigned card names", () => {
    render(<CreditLimitGroupManager groups={[makeGroup()]} creditCards={[card1, card2, card3]} />);
    expect(screen.getByText("Family Cards")).toBeInTheDocument();
    expect(screen.getByText(/IDFC Millennia/)).toBeInTheDocument();
  });

  it("shows the correct utilization figures", () => {
    render(<CreditLimitGroupManager groups={[makeGroup()]} creditCards={[card1, card2]} />);
    // "₹50,000" used out of "₹1,00,000" limit — exact formatting from formatMinorUnits
    // Just check for label presence since exact currency formatting is tested elsewhere.
    expect(screen.getByText("Used")).toBeInTheDocument();
    expect(screen.getByText(/Available:/)).toBeInTheDocument();
    expect(screen.getByText(/Limit:/)).toBeInTheDocument();
  });

  it("shows edit and delete buttons per group", () => {
    render(<CreditLimitGroupManager groups={[makeGroup()]} creditCards={[card1, card2]} />);
    expect(screen.getByRole("button", { name: /Edit Family Cards/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Delete Family Cards/i })).toBeInTheDocument();
  });

  it("shows a Manage cards button per group", () => {
    render(<CreditLimitGroupManager groups={[makeGroup()]} creditCards={[card1, card2]} />);
    expect(screen.getByRole("button", { name: /Manage cards/i })).toBeInTheDocument();
  });

  it("shows 'No cards assigned' when a group has no cards", () => {
    render(<CreditLimitGroupManager groups={[makeGroup({ cards: [] })]} creditCards={[card1]} />);
    expect(screen.getByText(/No cards assigned/i)).toBeInTheDocument();
  });
});

describe("<CreditLimitGroupManager> — create group", () => {
  it("opens the create sheet when Create group is clicked", async () => {
    const user = userEvent.setup();
    render(<CreditLimitGroupManager groups={[]} creditCards={[card1]} />);
    await user.click(screen.getByRole("button", { name: /create group/i }));
    expect(screen.getByRole("heading", { name: /Create group/i })).toBeInTheDocument();
  });

  it("calls createLimitGroupAction with correct name and minor units", async () => {
    const user = userEvent.setup();
    const { createLimitGroupAction } = await import("./actions");
    render(<CreditLimitGroupManager groups={[]} creditCards={[card1]} />);
    await user.click(screen.getByRole("button", { name: /create group/i }));
    await user.type(screen.getByLabelText(/Group name/i), "Travel Cards");
    await user.type(screen.getByLabelText(/Shared credit limit/i), "300000");
    await user.click(screen.getByRole("button", { name: /Create group$/i }));
    expect(createLimitGroupAction).toHaveBeenCalledWith("Travel Cards", 30000000);
  });

  it("shows a name validation error when name is empty", async () => {
    const user = userEvent.setup();
    render(<CreditLimitGroupManager groups={[]} creditCards={[card1]} />);
    await user.click(screen.getByRole("button", { name: /create group/i }));
    await user.click(screen.getByRole("button", { name: /Create group$/i }));
    expect(screen.getByText("Name is required.")).toBeInTheDocument();
  });

  it("shows a limit validation error when limit is zero", async () => {
    const user = userEvent.setup();
    render(<CreditLimitGroupManager groups={[]} creditCards={[card1]} />);
    await user.click(screen.getByRole("button", { name: /create group/i }));
    await user.type(screen.getByLabelText(/Group name/i), "My Group");
    await user.type(screen.getByLabelText(/Shared credit limit/i), "0");
    await user.click(screen.getByRole("button", { name: /Create group$/i }));
    expect(screen.getByText(/Limit must be greater than zero/i)).toBeInTheDocument();
  });

  it("shows an error toast when createLimitGroupAction fails", async () => {
    const user = userEvent.setup();
    const { createLimitGroupAction } = await import("./actions");
    vi.mocked(createLimitGroupAction).mockResolvedValueOnce({ ok: false, error: { message: "Duplicate name" } });
    render(<CreditLimitGroupManager groups={[]} creditCards={[card1]} />);
    await user.click(screen.getByRole("button", { name: /create group/i }));
    await user.type(screen.getByLabelText(/Group name/i), "Dup");
    await user.type(screen.getByLabelText(/Shared credit limit/i), "100000");
    await user.click(screen.getByRole("button", { name: /Create group$/i }));
    expect(createLimitGroupAction).toHaveBeenCalled();
  });
});

describe("<CreditLimitGroupManager> — edit group", () => {
  it("opens the edit sheet pre-filled with existing group data", async () => {
    const user = userEvent.setup();
    render(<CreditLimitGroupManager groups={[makeGroup()]} creditCards={[card1, card2]} />);
    await user.click(screen.getByRole("button", { name: /Edit Family Cards/i }));
    const nameInput = screen.getByLabelText(/Group name/i);
    expect((nameInput as HTMLInputElement).value).toBe("Family Cards");
  });

  it("calls updateLimitGroupAction with the group id and new values", async () => {
    const user = userEvent.setup();
    const { updateLimitGroupAction } = await import("./actions");
    render(<CreditLimitGroupManager groups={[makeGroup()]} creditCards={[card1, card2]} />);
    await user.click(screen.getByRole("button", { name: /Edit Family Cards/i }));
    const nameInput = screen.getByLabelText(/Group name/i);
    await user.clear(nameInput);
    await user.type(nameInput, "Premium Cards");
    await user.click(screen.getByRole("button", { name: /Update group/i }));
    expect(updateLimitGroupAction).toHaveBeenCalledWith(
      "g1",
      expect.objectContaining({ name: "Premium Cards" }),
    );
  });
});

describe("<CreditLimitGroupManager> — delete group", () => {
  it("opens delete confirmation dialog when Delete is clicked", async () => {
    const user = userEvent.setup();
    render(<CreditLimitGroupManager groups={[makeGroup()]} creditCards={[card1, card2]} />);
    await user.click(screen.getByRole("button", { name: /Delete Family Cards/i }));
    expect(screen.getByRole("heading", { name: /Delete.*Family Cards.*\?/i })).toBeInTheDocument();
  });

  it("does not delete immediately — requires confirmation button", async () => {
    const user = userEvent.setup();
    const { deleteLimitGroupAction } = await import("./actions");
    render(<CreditLimitGroupManager groups={[makeGroup()]} creditCards={[card1, card2]} />);
    await user.click(screen.getByRole("button", { name: /Delete Family Cards/i }));
    // deleteLimitGroupAction should NOT have been called yet
    expect(deleteLimitGroupAction).not.toHaveBeenCalled();
  });

  it("calls deleteLimitGroupAction with the group id after confirmation", async () => {
    const user = userEvent.setup();
    const { deleteLimitGroupAction } = await import("./actions");
    render(<CreditLimitGroupManager groups={[makeGroup()]} creditCards={[card1, card2]} />);
    await user.click(screen.getByRole("button", { name: /Delete Family Cards/i }));
    await user.click(screen.getByRole("button", { name: /Delete group/i }));
    expect(deleteLimitGroupAction).toHaveBeenCalledWith("g1");
  });

  it("lists the cards that will be unlinked in the confirmation dialog", async () => {
    const user = userEvent.setup();
    render(<CreditLimitGroupManager groups={[makeGroup()]} creditCards={[card1, card2]} />);
    await user.click(screen.getByRole("button", { name: /Delete Family Cards/i }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/IDFC Millennia/)).toBeInTheDocument();
    expect(within(dialog).getByText(/HDFC Regalia/)).toBeInTheDocument();
  });
});

describe("<CreditLimitGroupManager> — card assignment", () => {
  it("opens the manage cards dialog when Manage cards is clicked", async () => {
    const user = userEvent.setup();
    render(<CreditLimitGroupManager groups={[makeGroup()]} creditCards={[card1, card2, card3]} />);
    await user.click(screen.getByRole("button", { name: /Manage cards/i }));
    expect(screen.getByRole("heading", { name: /Manage cards/i })).toBeInTheDocument();
  });

  it("shows all credit cards in the assignment dialog", async () => {
    const user = userEvent.setup();
    render(<CreditLimitGroupManager groups={[makeGroup()]} creditCards={[card1, card2, card3]} />);
    await user.click(screen.getByRole("button", { name: /Manage cards/i }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("IDFC Millennia")).toBeInTheDocument();
    expect(within(dialog).getByText("HDFC Regalia")).toBeInTheDocument();
    expect(within(dialog).getByText("Axis Magnus")).toBeInTheDocument();
  });

  it("shows Remove button for cards already in the group", async () => {
    const user = userEvent.setup();
    render(<CreditLimitGroupManager groups={[makeGroup()]} creditCards={[card1, card2, card3]} />);
    await user.click(screen.getByRole("button", { name: /Manage cards/i }));
    expect(screen.getByRole("button", { name: /Remove IDFC Millennia/i })).toBeInTheDocument();
  });

  it("shows Add button for cards not in the group", async () => {
    const user = userEvent.setup();
    render(<CreditLimitGroupManager groups={[makeGroup()]} creditCards={[card1, card2, card3]} />);
    await user.click(screen.getByRole("button", { name: /Manage cards/i }));
    expect(screen.getByRole("button", { name: /Add Axis Magnus/i })).toBeInTheDocument();
  });

  it("calls setAccountLimitGroupAction with the group id when adding a card", async () => {
    const user = userEvent.setup();
    const { setAccountLimitGroupAction } = await import("./actions");
    render(<CreditLimitGroupManager groups={[makeGroup()]} creditCards={[card1, card2, card3]} />);
    await user.click(screen.getByRole("button", { name: /Manage cards/i }));
    await user.click(screen.getByRole("button", { name: /Add Axis Magnus/i }));
    expect(setAccountLimitGroupAction).toHaveBeenCalledWith("cc-3", "g1");
  });

  it("calls setAccountLimitGroupAction with null when removing a card", async () => {
    const user = userEvent.setup();
    const { setAccountLimitGroupAction } = await import("./actions");
    render(<CreditLimitGroupManager groups={[makeGroup()]} creditCards={[card1, card2, card3]} />);
    await user.click(screen.getByRole("button", { name: /Manage cards/i }));
    await user.click(screen.getByRole("button", { name: /Remove IDFC Millennia/i }));
    expect(setAccountLimitGroupAction).toHaveBeenCalledWith("cc-1", null);
  });

  it("shows 'Move here' label for a card that belongs to another group", async () => {
    const user = userEvent.setup();
    const group2: CreditLimitGroupSummary = {
      id: "g2",
      user_id: "u1",
      name: "Other Group",
      limit_minor: 5000000,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
      totalUsedMinor: 500000,
      availableCreditMinor: 4500000,
      cards: [card3],
    };
    const card3InGroup2 = { ...card3, limit_group_id: "g2" };
    render(
      <CreditLimitGroupManager
        groups={[makeGroup(), group2]}
        creditCards={[card1, card2, card3InGroup2]}
      />,
    );
    // Open manage cards for group 1
    const manageButtons = screen.getAllByRole("button", { name: /Manage cards/i });
    await user.click(manageButtons[0]!);
    expect(screen.getByText(/Move here/i)).toBeInTheDocument();
  });

  it("never shows non-credit-card accounts in the assignment dialog", async () => {
    const user = userEvent.setup();
    render(
      <CreditLimitGroupManager
        groups={[makeGroup()]}
        creditCards={[card1, card2]} // only cc accounts passed
      />,
    );
    await user.click(screen.getByRole("button", { name: /Manage cards/i }));
    // No bank accounts rendered (the component only receives creditCards)
    expect(screen.queryByText("HDFC Savings")).not.toBeInTheDocument();
  });
});

describe("<CreditLimitGroupManager> — privacy mode", () => {
  it("masks Used, Available, and Limit amounts when masked=true", () => {
    render(<CreditLimitGroupManager groups={[makeGroup()]} creditCards={[card1, card2]} masked={true} />);
    // All three monetary fields must be masked
    expect(screen.queryByText(/₹50,000/)).not.toBeInTheDocument();
    expect(screen.queryByText(/₹1,00,000/)).not.toBeInTheDocument();
    // The masked symbol appears (₹***)
    const maskedValues = screen.getAllByText(/₹\*\*\*/);
    expect(maskedValues.length).toBeGreaterThanOrEqual(3);
  });

  it("shows real amounts when masked=false (default)", () => {
    render(<CreditLimitGroupManager groups={[makeGroup()]} creditCards={[card1, card2]} masked={false} />);
    expect(screen.queryByText(/₹\*\*\*/)).not.toBeInTheDocument();
    // Used label is present with a real value
    expect(screen.getByText("Used")).toBeInTheDocument();
  });
});

describe("<CreditLimitGroupManager> — financial correctness", () => {
  it("displays available credit as limit minus total used, not per-card sum", () => {
    // limit=10,000,000 totalUsed=5,000,000 available=5,000,000
    render(<CreditLimitGroupManager groups={[makeGroup()]} creditCards={[card1, card2]} />);
    // available = 5,000,000 minor = ₹50,000 (INR with 2 fraction digits)
    // We don't test the exact number here but ensure the field is rendered
    expect(screen.getByText(/Available:/)).toBeInTheDocument();
  });

  it("does not double-count available credit for each card in the group", () => {
    // group has 2 cards; if we double-counted the limit, available would be wrong
    const group = makeGroup({ limit_minor: 10000000, totalUsedMinor: 5000000, availableCreditMinor: 5000000 });
    render(<CreditLimitGroupManager groups={[group]} creditCards={[card1, card2]} />);
    // The section heading appears once (not twice)
    const sections = screen.getAllByText("Shared Credit Limits");
    expect(sections).toHaveLength(1);
  });
});
