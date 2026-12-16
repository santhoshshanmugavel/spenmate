import { render, screen } from "@testing-library/react";
import { axe } from "jest-axe";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ApproveMcpProposalPage from "./page";

const mocks = vi.hoisted(() => ({
  createServerSupabaseClient: vi.fn(),
  approveTransfer: vi.fn(),
  confirmProposal: vi.fn(),
  cancelProposal: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({ createServerSupabaseClient: mocks.createServerSupabaseClient }));
vi.mock("./actions", () => ({
  approveMcpTransferAction: mocks.approveTransfer,
  confirmMcpProposalAction: mocks.confirmProposal,
  cancelMcpProposalAction: mocks.cancelProposal,
}));

const confirmation = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const session = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const bank = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const card = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

const transferPayload = {
  fromAccountId: bank,
  toAccountId: card,
  amountMinor: 12345,
  occurredAt: "2026-12-11T00:00:00+05:30",
};

interface Overrides {
  user?: { id: string } | null;
  proposal?: Record<string, unknown> | null;
  session?: Record<string, unknown> | null;
  privacy?: boolean;
  accounts?: Record<string, unknown>[];
}

function client(overrides: Overrides = {}) {
  const rows: Record<string, unknown> = {
    pending_confirmations: overrides.proposal === undefined
      ? {
          id: confirmation,
          user_id: "user-1",
          source: "mcp",
          command_type: "transfer",
          payload: transferPayload,
          preview: { summary: "Transfer from Bank to Card.", fields: [{ label: "Note", value: "Scheduled" }] },
          status: "pending",
          expires_at: "2999-01-01T00:00:00Z",
        }
      : overrides.proposal,
    mcp_sessions: overrides.session === undefined
      ? { id: session, user_id: "user-1", client_name: "My assistant", scopes: ["write"], expires_at: null, revoked_at: null }
      : overrides.session,
    profiles: { privacy_mode_enabled: overrides.privacy ?? false },
    accounts: overrides.accounts ?? [
      { id: bank, name: "Bank", type: "bank", currency: "INR", is_archived: false, deleted_at: null },
      { id: card, name: "Card", type: "credit_card", currency: "INR", is_archived: false, deleted_at: null },
    ],
  };
  return {
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user: overrides.user === undefined ? { id: "user-1" } : overrides.user } }) },
    from: (name: string) => {
      const filters: [string, unknown][] = [];
      const matches = (row: Record<string, unknown>) =>
        filters.every(([column, value]) => row[column] === undefined || row[column] === value);
      const query = {
        select: () => query,
        eq: (column: string, value: unknown) => {
          filters.push([column, value]);
          return query;
        },
        maybeSingle: async () => {
          const stored = rows[name];
          if (Array.isArray(stored)) return { data: stored.find(matches) ?? null, error: null };
          return { data: stored && matches(stored as Record<string, unknown>) ? stored : null, error: null };
        },
        in: async (column: string, values: unknown[]) => {
          const stored = rows[name];
          return {
            data: Array.isArray(stored) ? stored.filter((row) => values.includes(row[column])) : stored,
            error: null,
          };
        },
      };
      return query;
    },
  };
}

function renderPage(params: { confirmation?: string; session?: string } = { confirmation, session }) {
  return ApproveMcpProposalPage({ searchParams: Promise.resolve(params) });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.createServerSupabaseClient.mockResolvedValue(client());
});

describe("MCP approval page", () => {
  it("asks the visitor to sign in when there is no session", async () => {
    mocks.createServerSupabaseClient.mockResolvedValue(client({ user: null }));
    render(await renderPage());
    expect(screen.getByText(/Sign in and open a valid MCP approval link/)).toBeTruthy();
  });

  it("rejects a malformed approval link", async () => {
    render(await renderPage({ confirmation: "not-a-uuid", session }));
    expect(screen.getByText(/Sign in and open a valid MCP approval link/)).toBeTruthy();
  });

  it("does not reveal a proposal that is not owned by the signed-in user", async () => {
    mocks.createServerSupabaseClient.mockResolvedValue(client({
      proposal: {
        id: confirmation, user_id: "someone-else", source: "mcp", command_type: "transfer",
        payload: transferPayload, preview: {}, status: "pending", expires_at: "2999-01-01T00:00:00Z",
      },
    }));
    render(await renderPage());
    expect(screen.getByText(/This proposal or MCP session is unavailable/)).toBeTruthy();
  });

  it("rejects an expired proposal", async () => {
    mocks.createServerSupabaseClient.mockResolvedValue(client({
      proposal: {
        id: confirmation, user_id: "user-1", source: "mcp", command_type: "createTransaction",
        payload: { amountMinor: 100 }, preview: {}, status: "pending",
        expires_at: "2000-01-01T00:00:00Z",
      },
    }));
    render(await renderPage());
    expect(screen.getByText(/This proposal or MCP session is unavailable/)).toBeTruthy();
  });

  it("rejects a revoked MCP session", async () => {
    mocks.createServerSupabaseClient.mockResolvedValue(client({
      session: { id: session, user_id: "user-1", client_name: "My assistant", scopes: ["write"], expires_at: null, revoked_at: "2026-12-01T00:00:00Z" },
    }));
    render(await renderPage());
    expect(screen.getByText(/This proposal or MCP session is unavailable/)).toBeTruthy();
  });

  it("rejects an expired MCP session", async () => {
    mocks.createServerSupabaseClient.mockResolvedValue(client({
      session: { id: session, user_id: "user-1", client_name: "My assistant", scopes: ["write"], expires_at: "2000-01-01T00:00:00Z", revoked_at: null },
    }));
    render(await renderPage());
    expect(screen.getByText(/This proposal or MCP session is unavailable/)).toBeTruthy();
  });

  it("rejects a proposal that did not come from MCP", async () => {
    mocks.createServerSupabaseClient.mockResolvedValue(client({
      proposal: {
        id: confirmation, user_id: "user-1", source: "spensa", command_type: "createTransaction",
        payload: { amountMinor: 100 }, preview: {}, status: "pending", expires_at: "2999-01-01T00:00:00Z",
      },
    }));
    render(await renderPage());
    expect(screen.getByText(/This proposal or MCP session is unavailable/)).toBeTruthy();
  });

  it("blocks review while Privacy Mode is active", async () => {
    mocks.createServerSupabaseClient.mockResolvedValue(client({ privacy: true }));
    render(await renderPage());
    expect(screen.getByText(/Turn off Privacy Mode/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve this transfer" })).toBeNull();
  });

  it("shows the stored transfer and client for an explicit accessible approval", async () => {
    const { container } = render(await renderPage());
    expect(screen.getByText("My assistant")).toBeTruthy();
    expect(screen.getByText("Bank")).toBeTruthy();
    expect(screen.getByText("Card")).toBeTruthy();
    expect(screen.getByText(/123\.45/)).toBeTruthy();
    expect(screen.getByText(/Approval expires in five minutes/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Approve this transfer" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel proposal" })).toBeTruthy();
    expect(await axe(container)).toHaveNoViolations();
  });

  it("shows a non-transfer proposal with its stored preview and exact payload", async () => {
    mocks.createServerSupabaseClient.mockResolvedValue(client({
      proposal: {
        id: confirmation,
        user_id: "user-1",
        source: "mcp",
        command_type: "createTransaction",
        payload: { accountId: bank, amountMinor: 50000, occurredAt: "2026-12-11", description: "Groceries" },
        preview: { summary: "Record an expense of ₹500.", fields: [{ label: "Category", value: "Food" }] },
        status: "pending",
        expires_at: "2999-01-01T00:00:00Z",
      },
    }));
    const { container } = render(await renderPage());
    expect(screen.getByText("Record a transaction")).toBeTruthy();
    expect(screen.getByText("Record an expense of ₹500.")).toBeTruthy();
    expect(screen.getByText("Food")).toBeTruthy();
    expect(screen.getByText("₹500.00")).toBeTruthy();
    expect(screen.getByText("Groceries")).toBeTruthy();
    expect(screen.getByText(/This proposal expires at 2999-01-01 00:00 UTC/)).toBeTruthy();
    expect(screen.queryByText(/Approval expires in five minutes/)).toBeNull();
    expect(screen.getByRole("button", { name: "Approve this action" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve this transfer" })).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it("formats payload amounts with the owning account's currency and fraction digits", async () => {
    mocks.createServerSupabaseClient.mockResolvedValue(client({
      accounts: [{ id: bank, name: "Yen account", type: "bank", currency: "JPY", is_archived: false, deleted_at: null }],
      proposal: {
        id: confirmation,
        user_id: "user-1",
        source: "mcp",
        command_type: "createTransaction",
        payload: { accountId: bank, amountMinor: 50000 },
        preview: {},
        status: "pending",
        expires_at: "2999-01-01T00:00:00Z",
      },
    }));
    render(await renderPage());
    expect(screen.getByText("¥50,000")).toBeTruthy();
    expect(screen.queryByText("₹500.00")).toBeNull();
  });
});
