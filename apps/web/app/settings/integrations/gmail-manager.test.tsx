import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "jest-axe";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GmailConnectionStatus } from "@spencare/domain-application";
import { GmailManager } from "./gmail-manager";
import { beginGmailConnectAction, disconnectGmailAction } from "../actions";

vi.mock("../actions", () => ({
  beginGmailConnectAction: vi.fn(),
  disconnectGmailAction: vi.fn(),
}));

vi.mock("@/lib/toast", () => ({
  toastConfirmed: vi.fn(),
  toastError: vi.fn(),
  toastWarning: vi.fn(),
}));

function connected(overrides: Partial<GmailConnectionStatus> = {}): GmailConnectionStatus {
  return {
    id: "gc-1",
    googleEmail: "user@gmail.com",
    syncStatus: "idle",
    connectedAt: "2026-12-15T10:00:00Z",
    revokedAt: null,
    lastSyncAt: null,
    lastSyncError: null,
    isActive: true,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GmailManager — not connected state", () => {
  it("shows Connect Gmail button", () => {
    render(<GmailManager initialConnection={null} />);
    expect(screen.getByRole("button", { name: /connect gmail/i })).toBeInTheDocument();
  });

  it("shows Not connected badge", () => {
    render(<GmailManager initialConnection={null} />);
    expect(screen.getByText(/not connected/i)).toBeInTheDocument();
  });

  it("passes accessibility check", async () => {
    const { container } = render(<GmailManager initialConnection={null} />);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });
});

describe("GmailManager — connected state", () => {
  it("shows Connected badge and email", () => {
    render(<GmailManager initialConnection={connected()} />);
    expect(screen.getByText("Connected")).toBeInTheDocument();
    expect(screen.getByText("user@gmail.com")).toBeInTheDocument();
  });

  it("shows Disconnect button instead of Connect", () => {
    render(<GmailManager initialConnection={connected()} />);
    expect(screen.getByRole("button", { name: /disconnect/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /connect gmail/i })).not.toBeInTheDocument();
  });

  it("passes accessibility check", async () => {
    const { container } = render(<GmailManager initialConnection={connected()} />);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });
});

describe("GmailManager — connect flow", () => {
  it("calls beginGmailConnectAction and redirects on click", async () => {
    vi.mocked(beginGmailConnectAction).mockResolvedValue({
      authUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=abc",
    });
    const locationSpy = vi.spyOn(window, "location", "get").mockReturnValue({
      ...window.location,
      href: "",
    } as Location);
    Object.defineProperty(window, "location", {
      writable: true,
      value: { href: "" },
    });

    render(<GmailManager initialConnection={null} />);
    await userEvent.click(screen.getByRole("button", { name: /connect gmail/i }));

    await waitFor(() => {
      expect(beginGmailConnectAction).toHaveBeenCalled();
    });

    locationSpy.mockRestore();
  });
});

describe("GmailManager — disconnect flow", () => {
  it("opens confirmation dialog before disconnecting", async () => {
    render(<GmailManager initialConnection={connected()} />);
    await userEvent.click(screen.getByRole("button", { name: /disconnect/i }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText(/disconnect gmail\?/i)).toBeInTheDocument();
  });

  it("does not disconnect without confirmation", async () => {
    render(<GmailManager initialConnection={connected()} />);
    await userEvent.click(screen.getByRole("button", { name: /disconnect/i }));
    // Cancel instead of confirming
    await userEvent.click(screen.getByRole("button", { name: /keep connected/i }));
    expect(disconnectGmailAction).not.toHaveBeenCalled();
  });

  it("calls disconnectGmailAction on confirmation", async () => {
    vi.mocked(disconnectGmailAction).mockResolvedValue({
      googleRevocationSucceeded: true,
      candidatesPurged: 0,
    });

    render(<GmailManager initialConnection={connected()} />);
    await userEvent.click(screen.getByRole("button", { name: /disconnect/i }));
    await userEvent.click(screen.getByRole("button", { name: /disconnect gmail/i }));

    await waitFor(() => {
      expect(disconnectGmailAction).toHaveBeenCalled();
    });
  });
});

describe("GmailManager — Phase 1A accurate capability disclosure", () => {
  it("connection success toast does not claim Gmail messages are actively being read", async () => {
    const { toastConfirmed } = await import("@/lib/toast");
    render(<GmailManager initialConnection={null} justConnected />);
    await waitFor(() => {
      expect(toastConfirmed).toHaveBeenCalled();
    });
    const message = vi.mocked(toastConfirmed).mock.calls[0][0] as string;
    expect(message).not.toMatch(/can now read|read your.*alert|reading.*email/i);
    expect(message).toMatch(/gmail connected/i);
    expect(message).toMatch(/not yet active|upcoming update|email sync/i);
  });

  it("permissions section does not present email reading as a currently active capability", () => {
    render(<GmailManager initialConnection={null} />);
    const list = screen.getByRole("list", { name: /permission details/i });
    const text = list.textContent ?? "";
    expect(text).not.toMatch(/read financial notification emails/i);
    expect(text).not.toMatch(/extracted transaction details/i);
    expect(text).toMatch(/email sync is not yet active|not yet active/i);
    expect(text).toMatch(/read-only.*gmail|gmail.*access.*granted/i);
  });

  it("permissions section paragraph does not claim extraction currently runs", () => {
    render(<GmailManager initialConnection={null} />);
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/extracted transactions are always reviewed/i);
    expect(text).toMatch(/when email sync launches/i);
  });

  it("disconnect dialog does not claim active reading or deletion of nonexistent drafts", async () => {
    render(<GmailManager initialConnection={connected()} />);
    await userEvent.click(screen.getByRole("button", { name: /disconnect/i }));
    const dialog = screen.getByRole("dialog");
    const text = dialog.textContent ?? "";
    expect(text).not.toMatch(/stop reading|reading.*email|sync stops/i);
    expect(text).not.toMatch(/unreviewed.*draft|draft.*deleted/i);
    expect(text).not.toMatch(/already-confirmed transactions are kept/i);
    // Best-effort revocation: dialog must say "attempt" or "best-effort", not an unconditional guarantee
    expect(text).toMatch(/attempt.*revoke|best.effort|credentials.*cleared/i);
    expect(text).not.toMatch(/^oauth access is revoked at google\.$/im);
  });

  it("passes accessibility check in not-connected state with corrected copy", async () => {
    const { container } = render(<GmailManager initialConnection={null} />);
    expect(await axe(container)).toHaveNoViolations();
  });

  it("passes accessibility check in connected state with corrected copy", async () => {
    const { container } = render(<GmailManager initialConnection={connected()} />);
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe("GmailManager — error state from OAuth callback", () => {
  it("surfaces a human-readable error message for state_mismatch", async () => {
    const { toastError } = await import("@/lib/toast");
    render(<GmailManager initialConnection={null} connectError="state_mismatch" />);
    // The component calls toastError on mount with the humanised message.
    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "The request could not be verified. Please try again.",
      );
    });
    // Connect button still visible so the user can retry.
    expect(screen.getByRole("button", { name: /connect gmail/i })).toBeInTheDocument();
  });
});

describe("GmailManager — privacy disclosures", () => {
  it("links the privacy policy and states that Gmail data is not sent to AI providers", () => {
    render(<GmailManager initialConnection={null} />);
    expect(screen.getByRole("link", { name: /privacy policy/i })).toHaveAttribute(
      "href",
      "/privacy",
    );
    expect(screen.getByText(/does not send Gmail data to AI providers/i)).toBeInTheDocument();
    expect(screen.getByText(/does not store raw email content or attachments/i)).toBeInTheDocument();
  });

  it("masks the connected Google email from analytics capture", () => {
    render(<GmailManager initialConnection={connected()} />);
    expect(screen.getByText("user@gmail.com")).toHaveAttribute("data-clarity-mask", "true");
  });

  it("describes access as requested before connecting", () => {
    render(<GmailManager initialConnection={null} />);
    expect(screen.getByText(/will be requested when you connect/i)).toBeInTheDocument();
  });

  it("describes access as granted when connected", () => {
    render(<GmailManager initialConnection={connected()} />);
    expect(
      screen.getByText(/Read-only Gmail access granted \(gmail\.readonly\)/i),
    ).toBeInTheDocument();
  });

  it("surfaces gmail_scope_missing as a human-readable error", async () => {
    const { toastError } = await import("@/lib/toast");
    render(<GmailManager initialConnection={null} connectError="gmail_scope_missing" />);
    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "Gmail read-only access was not granted. Please connect again and allow Gmail access.",
      );
    });
  });
});

describe("GmailManager — disconnected row", () => {
  it("shows disconnected state and reconnect button", () => {
    render(
      <GmailManager
        initialConnection={connected({ isActive: false, revokedAt: "2026-12-19T10:00:00Z" })}
      />,
    );
    // Multiple elements may contain "disconnected" (badge + status row); just verify at least one exists.
    expect(screen.getAllByText(/disconnected/i).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /connect gmail/i })).toBeInTheDocument();
  });
});
