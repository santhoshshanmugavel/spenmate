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

// ---------------------------------------------------------------------------
// Not-connected state — with and without gmailConnectEnabled
// ---------------------------------------------------------------------------

describe("GmailManager — not connected state (connect unavailable)", () => {
  it("does not show Connect Gmail button when gmailConnectEnabled is false", () => {
    render(<GmailManager initialConnection={null} gmailConnectEnabled={false} />);
    expect(screen.queryByRole("button", { name: /connect gmail/i })).not.toBeInTheDocument();
  });

  it("shows an unavailable message when gmailConnectEnabled is false", () => {
    render(<GmailManager initialConnection={null} gmailConnectEnabled={false} />);
    expect(screen.getByText(/not yet available in this release/i)).toBeInTheDocument();
  });

  it("does not show Connect Gmail button when gmailConnectEnabled is not provided", () => {
    render(<GmailManager initialConnection={null} />);
    expect(screen.queryByRole("button", { name: /connect gmail/i })).not.toBeInTheDocument();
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

describe("GmailManager — not connected state (connect available)", () => {
  it("shows Connect Gmail button when gmailConnectEnabled is true", () => {
    render(<GmailManager initialConnection={null} gmailConnectEnabled />);
    expect(screen.getByRole("button", { name: /connect gmail/i })).toBeInTheDocument();
  });

  it("does not show the unavailable message when gmailConnectEnabled is true", () => {
    render(<GmailManager initialConnection={null} gmailConnectEnabled />);
    expect(screen.queryByText(/not yet available in this release/i)).not.toBeInTheDocument();
  });

  it("passes accessibility check with connect available", async () => {
    const { container } = render(<GmailManager initialConnection={null} gmailConnectEnabled />);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });
});

// ---------------------------------------------------------------------------
// Connected state
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Disclosure dialog — pre-connect gate
// ---------------------------------------------------------------------------

describe("GmailManager — disclosure dialog before connect", () => {
  it("opens the disclosure dialog when Connect Gmail is clicked", async () => {
    render(<GmailManager initialConnection={null} gmailConnectEnabled />);
    await userEvent.click(screen.getByRole("button", { name: /connect gmail/i }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText(/connect gmail.*read-only access/i)).toBeInTheDocument();
  });

  it("does NOT call beginGmailConnectAction when the disclosure dialog opens", async () => {
    render(<GmailManager initialConnection={null} gmailConnectEnabled />);
    await userEvent.click(screen.getByRole("button", { name: /connect gmail/i }));
    expect(beginGmailConnectAction).not.toHaveBeenCalled();
  });

  it("does NOT call beginGmailConnectAction when Cancel is pressed", async () => {
    render(<GmailManager initialConnection={null} gmailConnectEnabled />);
    await userEvent.click(screen.getByRole("button", { name: /connect gmail/i }));
    await userEvent.click(screen.getByRole("button", { name: /cancel/i }));
    expect(beginGmailConnectAction).not.toHaveBeenCalled();
  });

  it("closes the dialog without redirecting when Cancel is pressed", async () => {
    render(<GmailManager initialConnection={null} gmailConnectEnabled />);
    await userEvent.click(screen.getByRole("button", { name: /connect gmail/i }));
    await userEvent.click(screen.getByRole("button", { name: /cancel/i }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(beginGmailConnectAction).not.toHaveBeenCalled();
  });

  it("calls beginGmailConnectAction only after 'I understand, connect Gmail' is pressed", async () => {
    vi.mocked(beginGmailConnectAction).mockResolvedValue({
      authUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=abc",
    });
    Object.defineProperty(window, "location", { writable: true, value: { href: "" } });

    render(<GmailManager initialConnection={null} gmailConnectEnabled />);
    await userEvent.click(screen.getByRole("button", { name: /connect gmail/i }));

    // Action must NOT be called yet
    expect(beginGmailConnectAction).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: /i understand, connect gmail/i }));

    await waitFor(() => {
      expect(beginGmailConnectAction).toHaveBeenCalledOnce();
    });
  });

  it("passes accessibility check with disclosure dialog open", async () => {
    render(<GmailManager initialConnection={null} gmailConnectEnabled />);
    await userEvent.click(screen.getByRole("button", { name: /connect gmail/i }));
    // Radix Dialog portals into document.body, so axe must run on document.body
    // to include the dialog content; axe(container) would miss the portal.
    const results = await axe(document.body);
    expect(results).toHaveNoViolations();
  });
});

// ---------------------------------------------------------------------------
// Disclosure dialog — content accuracy
// ---------------------------------------------------------------------------

describe("GmailManager — disclosure dialog content accuracy", () => {
  async function openDisclosure() {
    render(<GmailManager initialConnection={null} gmailConnectEnabled />);
    await userEvent.click(screen.getByRole("button", { name: /connect gmail/i }));
    return screen.getByRole("dialog");
  }

  it("names the gmail.readonly scope", async () => {
    const dialog = await openDisclosure();
    expect(dialog.textContent).toMatch(/gmail\.readonly/);
  });

  it("names the openid and email scopes", async () => {
    const dialog = await openDisclosure();
    expect(dialog.textContent).toMatch(/openid/);
    expect(dialog.textContent).toMatch(/\bemail\b/);
  });

  it("states Spenmate cannot send, modify or delete email", async () => {
    const dialog = await openDisclosure();
    expect(dialog.textContent).toMatch(/cannot send.*modify.*delete.*email/i);
  });

  it("explains metadata-first processing", async () => {
    const dialog = await openDisclosure();
    expect(dialog.textContent).toMatch(/metadata.*first|sender.*subject.*date/i);
  });

  it("explains attachments are never fetched", async () => {
    const dialog = await openDisclosure();
    expect(dialog.textContent).toMatch(/attachment.*never fetched|never.*fetch.*attachment/i);
  });

  it("states raw email body is not stored", async () => {
    const dialog = await openDisclosure();
    expect(dialog.textContent).toMatch(/raw email.*not stored|raw.*body.*not.*stored/i);
  });

  it("states Gmail messages are never sent to an AI provider and Spensa never sees individual records", async () => {
    const dialog = await openDisclosure();
    expect(dialog.textContent).toMatch(/never sent to an AI provider/i);
    expect(dialog.textContent).toMatch(/Spensa never sees\s+individual Gmail-derived transaction records/i);
  });

  it("explains the separate consent required for aggregate Gmail-derived figures in Spensa", async () => {
    const dialog = await openDisclosure();
    expect(dialog.textContent).toMatch(/separate, explicit consent/i);
    expect(dialog.textContent).toMatch(/aggregate\s+financial figures that may reflect Gmail-imported transactions/i);
    expect(dialog.textContent).toMatch(/Connecting Gmail does not give that\s+consent/i);
    expect(dialog.textContent).not.toMatch(/not sent to any AI provider/i);
  });

  it("explains the user can disconnect", async () => {
    const dialog = await openDisclosure();
    expect(dialog.textContent).toMatch(/disconnect at any time/i);
  });

  it("links the privacy policy inside the dialog", async () => {
    await openDisclosure();
    const links = screen.getAllByRole("link", { name: /privacy policy/i });
    expect(links.length).toBeGreaterThan(0);
  });

  it("lists stored encrypted token", async () => {
    const dialog = await openDisclosure();
    expect(dialog.textContent).toMatch(/encrypted.*token|refresh token.*AES/i);
  });

  it("states pending candidates are deleted on disconnect", async () => {
    const dialog = await openDisclosure();
    expect(dialog.textContent).toMatch(/unreviewed.*deleted|delete.*unreviewed/i);
  });
});

// ---------------------------------------------------------------------------
// Disconnect flow
// ---------------------------------------------------------------------------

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

  it("disconnect confirmation mentions pending candidates are deleted", async () => {
    render(<GmailManager initialConnection={connected()} />);
    await userEvent.click(screen.getByRole("button", { name: /disconnect/i }));
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toMatch(/pending.*unreviewed.*candidates.*deleted|candidates.*deleted/i);
  });

  it("disconnect confirmation states best-effort revocation, not an unconditional guarantee", async () => {
    render(<GmailManager initialConnection={connected()} />);
    await userEvent.click(screen.getByRole("button", { name: /disconnect/i }));
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toMatch(/attempt.*revoke|best.effort|credentials.*cleared/i);
    expect(dialog.textContent).not.toMatch(/^oauth access is revoked at google\.$/im);
  });
});

// ---------------------------------------------------------------------------
// Capability disclosure (permissions section accuracy)
// ---------------------------------------------------------------------------

describe("GmailManager — permissions section accuracy", () => {
  it("links the privacy policy", () => {
    render(<GmailManager initialConnection={null} />);
    const link = screen.getByRole("link", { name: /privacy policy/i });
    expect(link).toHaveAttribute("href", "/privacy");
  });

  it("states Gmail content is never sent to AI and aggregate figures require separate consent", () => {
    render(<GmailManager initialConnection={null} />);
    const text = document.body.textContent ?? "";
    expect(text).toMatch(/never sent to AI/i);
    expect(text).toMatch(/aggregate\s+Gmail-derived figures require separate consent/i);
    expect(text).not.toMatch(/not sent to any AI provider/i);
  });

  it("states raw email content or attachments are not stored", () => {
    render(<GmailManager initialConnection={null} />);
    const text = document.body.textContent ?? "";
    expect(text).toMatch(/not store raw email|does not store raw/i);
  });

  it("masks the connected Google email from analytics capture", () => {
    render(<GmailManager initialConnection={connected()} />);
    expect(screen.getByText("user@gmail.com")).toHaveAttribute("data-clarity-mask", "true");
  });

  it("describes access as requested before connecting (not-connected)", () => {
    render(<GmailManager initialConnection={null} />);
    expect(screen.getByText(/will be requested when you connect/i)).toBeInTheDocument();
  });

  it("describes access as granted when connected", () => {
    render(<GmailManager initialConnection={connected()} />);
    expect(
      screen.getByText(/Read-only Gmail access granted \(gmail\.readonly\)/i),
    ).toBeInTheDocument();
  });

  it("connection success toast does not claim Gmail messages are actively being read in future tense", async () => {
    const { toastConfirmed } = await import("@/lib/toast");
    render(<GmailManager initialConnection={null} justConnected />);
    await waitFor(() => {
      expect(toastConfirmed).toHaveBeenCalled();
    });
    const message = vi.mocked(toastConfirmed).mock.calls[0]?.[0] as string;
    expect(message).toMatch(/gmail connected/i);
    expect(message).not.toMatch(/can now read|reading.*email/i);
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

// ---------------------------------------------------------------------------
// Error state from OAuth callback
// ---------------------------------------------------------------------------

describe("GmailManager — error state from OAuth callback", () => {
  it("surfaces a human-readable error message for state_mismatch", async () => {
    const { toastError } = await import("@/lib/toast");
    render(<GmailManager initialConnection={null} connectError="state_mismatch" />);
    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "The request could not be verified. Please try again.",
      );
    });
  });

  it("shows Connect Gmail button when connect is enabled after an error (can retry)", () => {
    render(<GmailManager initialConnection={null} gmailConnectEnabled connectError="state_mismatch" />);
    expect(screen.getByRole("button", { name: /connect gmail/i })).toBeInTheDocument();
  });

  it("does not show Connect Gmail button when gmailConnectEnabled=false (even after error)", () => {
    render(<GmailManager initialConnection={null} gmailConnectEnabled={false} connectError="state_mismatch" />);
    expect(screen.queryByRole("button", { name: /connect gmail/i })).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Disconnected row
// ---------------------------------------------------------------------------

describe("GmailManager — disconnected row", () => {
  it("shows disconnected state", () => {
    render(
      <GmailManager
        initialConnection={connected({ isActive: false, revokedAt: "2026-12-19T10:00:00Z" })}
      />,
    );
    expect(screen.getAllByText(/disconnected/i).length).toBeGreaterThan(0);
  });

  it("shows Connect Gmail button when connect is enabled after disconnect", () => {
    render(
      <GmailManager
        initialConnection={connected({ isActive: false, revokedAt: "2026-12-19T10:00:00Z" })}
        gmailConnectEnabled
      />,
    );
    expect(screen.getByRole("button", { name: /connect gmail/i })).toBeInTheDocument();
  });

  it("does not show Connect Gmail button when gmailConnectEnabled=false (disconnected)", () => {
    render(
      <GmailManager
        initialConnection={connected({ isActive: false, revokedAt: "2026-12-19T10:00:00Z" })}
        gmailConnectEnabled={false}
      />,
    );
    expect(screen.queryByRole("button", { name: /connect gmail/i })).not.toBeInTheDocument();
  });
});
