import { render, screen } from "@testing-library/react";
import { axe } from "jest-axe";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ApproveMcpProposalPage from "./page";

const mocks = vi.hoisted(() => ({
  createServerSupabaseClient: vi.fn(),
  approve: vi.fn(),
  confirm: vi.fn(),
  cancel: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({ createServerSupabaseClient: mocks.createServerSupabaseClient }));
vi.mock("./actions", () => ({
  approveMcpTransferAction: mocks.approve,
  confirmMcpProposalAction: mocks.confirm,
  cancelMcpProposalAction: mocks.cancel,
}));

const confirmation = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const session = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const bank = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const card = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const payload = { fromAccountId: bank, toAccountId: card, amountMinor: 12345, occurredAt: "2026-12-11T00:00:00+05:30" };

const itemizedPreview = {
  summary: "Record one INR 255.69 purchase from Setron Retail Pvt Ltd Alandur with 1 categorized items.",
  fields: [
    { label: "Account", value: "IDFC First Digital UPI" },
    { label: "Merchant", value: "Setron Retail Pvt Ltd Alandur" },
    { label: "1. Snacks", value: "INR 255.69 · Snacks" },
    { label: "Total", value: "INR 255.69" },
    { label: "Date", value: "2026-12-27T20:20:00+05:30" },
  ],
};

interface Cell { id: string; source: string; command_type: string; payload: unknown; preview?: unknown; status: string; expires_at: string }

function client(overrides: Partial<{
  proposal: Partial<Cell>;
  sessionRow: Record<string, unknown> | null;
  privacy: boolean;
  accounts: Record<string, unknown>[];
  noProposal: boolean;
}> = {}) {
  const {
    proposal = {},
    sessionRow = { id: session, client_name: "My assistant", scopes: ["write"], expires_at: null, revoked_at: null },
    privacy = false,
    accounts = [
      { id: bank, name: "Bank", type: "bank", currency: "INR", is_archived: false, deleted_at: null },
      { id: card, name: "Card", type: "credit_card", currency: "INR", is_archived: false, deleted_at: null },
    ],
    noProposal = false,
  } = overrides;
  const row: Cell = {
    id: confirmation,
    source: "mcp",
    command_type: "transfer",
    payload,
    preview: itemizedPreview,
    status: "pending",
    expires_at: "2999-01-01T00:00:00Z",
    ...proposal,
  };
  const rows: Record<string, unknown> = {
    pending_confirmations: noProposal ? null : row,
    mcp_sessions: sessionRow,
    profiles: { privacy_mode_enabled: privacy },
    accounts,
  };
  return {
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: "user-1" } } }) },
    from: (name: string) => {
      const query = {
        select: () => query,
        eq: () => query,
        gt: () => query,
        order: () => query,
        limit: () => query,
        maybeSingle: async () => ({ data: rows[name] ?? null, error: null }),
        in: async () => ({ data: rows[name], error: null }),
      };
      return query;
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.createServerSupabaseClient.mockResolvedValue(client());
});

describe("MCP transfer approval page (dedicated flow)", () => {
  it("shows the stored transfer and client for an explicit accessible approval", async () => {
    const page = await ApproveMcpProposalPage({ searchParams: Promise.resolve({ confirmation, session }) });
    const { container } = render(page);
    expect(screen.getByText("My assistant")).toBeTruthy();
    expect(screen.getByText("Bank")).toBeTruthy();
    expect(screen.getByText("Card")).toBeTruthy();
    expect(screen.getByText(/123\.45/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Approve this transfer" })).toBeTruthy();
    expect(await axe(container)).toHaveNoViolations();
  });

  it("never shows the amount or approval control while Privacy Mode is active", async () => {
    mocks.createServerSupabaseClient.mockResolvedValue(client({ privacy: true }));
    render(await ApproveMcpProposalPage({ searchParams: Promise.resolve({ confirmation, session }) }));
    expect(screen.getByText(/Turn off Privacy Mode/)).toBeTruthy();
    expect(screen.queryByText(/123\.45/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Approve this transfer" })).toBeNull();
  });
});

describe("MCP generic proposal approval page (P0 incident surface)", () => {
  const generic = { command_type: "createItemizedTransaction", payload: { accountId: bank, amountMinor: 25569 } };

  it("renders the stored preview and Confirm/Cancel controls for a pending itemized proposal, without requiring a session param", async () => {
    mocks.createServerSupabaseClient.mockResolvedValue(client({ proposal: generic }));
    const page = await ApproveMcpProposalPage({ searchParams: Promise.resolve({ confirmation }) });
    const { container } = render(page);
    expect(screen.getByText("Setron Retail Pvt Ltd Alandur")).toBeTruthy();
    expect(screen.getByText("IDFC First Digital UPI")).toBeTruthy();
    expect(screen.getAllByText(/INR 255\.69/).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Confirm" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(await axe(container)).toHaveNoViolations();
  });

  it("shows the proposing client name when the approval link carries a session", async () => {
    mocks.createServerSupabaseClient.mockResolvedValue(client({ proposal: generic }));
    const page = await ApproveMcpProposalPage({ searchParams: Promise.resolve({ confirmation, session }) });
    render(page);
    expect(screen.getByText(/Review this proposal from My assistant/)).toBeTruthy();
  });

  it("renders a confirmed-state card (no Confirm button) for an already-confirmed proposal", async () => {
    mocks.createServerSupabaseClient.mockResolvedValue(
      client({ proposal: { ...generic, status: "confirmed" } }),
    );
    const page = await ApproveMcpProposalPage({ searchParams: Promise.resolve({ confirmation }) });
    render(page);
    expect(screen.getByText("Confirmed")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Approve this transfer" })).toBeNull();
  });

  it("renders the expired state without any approval control", async () => {
    mocks.createServerSupabaseClient.mockResolvedValue(
      client({ proposal: { ...generic, status: "pending", expires_at: "2000-01-01T00:00:00Z" } }),
    );
    const page = await ApproveMcpProposalPage({ searchParams: Promise.resolve({ confirmation }) });
    render(page);
    expect(screen.getAllByText(/expired/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/This proposal expired before it was confirmed/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
  });

  it("points MCP privacy-mode proposals at Settings instead of confirming them", async () => {
    mocks.createServerSupabaseClient.mockResolvedValue(
      client({ proposal: { command_type: "updatePrivacyMode", payload: { enabled: true } } }),
    );
    const page = await ApproveMcpProposalPage({ searchParams: Promise.resolve({ confirmation }) });
    render(page);
    expect(screen.getByText(/only you can change directly/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
  });

  it("rejects spensa/web-sourced proposals on this MCP-only page", async () => {
    mocks.createServerSupabaseClient.mockResolvedValue(
      client({ proposal: { source: "spensa", command_type: "createTransaction" } }),
    );
    const page = await ApproveMcpProposalPage({ searchParams: Promise.resolve({ confirmation }) });
    render(page);
    expect(screen.getByText(/not created by an MCP client/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
  });

  it("shows the unavailable state when the proposal belongs to no one (foreign/missing row)", async () => {
    mocks.createServerSupabaseClient.mockResolvedValue(client({ noProposal: true }));
    const page = await ApproveMcpProposalPage({ searchParams: Promise.resolve({ confirmation }) });
    render(page);
    expect(screen.getByText(/This proposal is unavailable/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
  });
});
