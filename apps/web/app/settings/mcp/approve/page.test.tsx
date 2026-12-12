import { render, screen } from "@testing-library/react";
import { axe } from "jest-axe";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ApproveMcpTransferPage from "./page";

const mocks = vi.hoisted(() => ({
  createServerSupabaseClient: vi.fn(),
  approve: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({ createServerSupabaseClient: mocks.createServerSupabaseClient }));
vi.mock("./actions", () => ({ approveMcpTransferAction: mocks.approve }));

const confirmation = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const session = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const bank = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const card = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const payload = { fromAccountId: bank, toAccountId: card, amountMinor: 12345, occurredAt: "2026-12-11T00:00:00+05:30" };

function client(privacy = false) {
  const rows: Record<string, unknown> = {
    pending_confirmations: { id: confirmation, source: "mcp", command_type: "transfer", payload, status: "pending", expires_at: "2999-01-01T00:00:00Z" },
    mcp_sessions: { id: session, client_name: "My assistant", scopes: ["write"], expires_at: null, revoked_at: null },
    profiles: { privacy_mode_enabled: privacy },
    accounts: [
      { id: bank, name: "Bank", type: "bank", currency: "INR", is_archived: false, deleted_at: null },
      { id: card, name: "Card", type: "credit_card", currency: "INR", is_archived: false, deleted_at: null },
    ],
  };
  return {
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: "user-1" } } }) },
    from: (name: string) => {
      const query = {
        select: () => query,
        eq: () => query,
        maybeSingle: async () => ({ data: rows[name], error: null }),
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

describe("MCP transfer approval page", () => {
  it("shows the stored transfer and client for an explicit accessible approval", async () => {
    const page = await ApproveMcpTransferPage({ searchParams: Promise.resolve({ confirmation, session }) });
    const { container } = render(page);
    expect(screen.getByText("My assistant")).toBeTruthy();
    expect(screen.getByText("Bank")).toBeTruthy();
    expect(screen.getByText("Card")).toBeTruthy();
    expect(screen.getByText(/123\.45/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Approve this transfer" })).toBeTruthy();
    expect(await axe(container)).toHaveNoViolations();
  });

  it("never shows the amount or approval control while Privacy Mode is active", async () => {
    mocks.createServerSupabaseClient.mockResolvedValue(client(true));
    render(await ApproveMcpTransferPage({ searchParams: Promise.resolve({ confirmation, session }) }));
    expect(screen.getByText(/Turn off Privacy Mode/)).toBeTruthy();
    expect(screen.queryByText(/123\.45/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Approve this transfer" })).toBeNull();
  });
});
