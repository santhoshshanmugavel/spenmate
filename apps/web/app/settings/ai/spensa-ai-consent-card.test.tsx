import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "jest-axe";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SpensaAiConsentCard } from "./spensa-ai-consent-card";
import { grantSpensaAiConsentAction, revokeSpensaAiConsentAction } from "../actions";

vi.mock("../actions", () => ({
  grantSpensaAiConsentAction: vi.fn(),
  revokeSpensaAiConsentAction: vi.fn(),
}));

const CURRENT_VERSION = "v1";

beforeEach(() => {
  vi.clearAllMocks();
});

// ─── State helpers ───────────────────────────────────────────────────────────

function renderGrantState() {
  return render(
    <SpensaAiConsentCard
      consentAt={null}
      consentVersion={null}
      currentVersion={CURRENT_VERSION}
      hasGmailDerivedTransactions={true}
    />,
  );
}

function renderConsentGrantedState() {
  return render(
    <SpensaAiConsentCard
      consentAt="2026-12-21T10:00:00Z"
      consentVersion={CURRENT_VERSION}
      currentVersion={CURRENT_VERSION}
      hasGmailDerivedTransactions={true}
    />,
  );
}

function renderNoActiveDataRevokeState() {
  return render(
    <SpensaAiConsentCard
      consentAt="2026-12-21T10:00:00Z"
      consentVersion={CURRENT_VERSION}
      currentVersion={CURRENT_VERSION}
      hasGmailDerivedTransactions={false}
    />,
  );
}

function renderStaleVersionState() {
  return render(
    <SpensaAiConsentCard
      consentAt="2026-10-01T10:00:00Z"
      consentVersion="v0"
      currentVersion={CURRENT_VERSION}
      hasGmailDerivedTransactions={true}
    />,
  );
}

// ─── Accessibility: axe automated audit ─────────────────────────────────────

describe("<SpensaAiConsentCard> — automated axe accessibility", () => {
  it("State 1: grant required (Gmail-derived transactions exist, no consent) — no axe violations", async () => {
    const { container } = renderGrantState();
    expect(await axe(container)).toHaveNoViolations();
  });

  it("State 2: consent granted with Gmail-derived transactions present — no axe violations", async () => {
    const { container } = renderConsentGrantedState();
    expect(await axe(container)).toHaveNoViolations();
  });

  it("State 3: consent granted, no current Gmail-derived transactions — no axe violations", async () => {
    const { container } = renderNoActiveDataRevokeState();
    expect(await axe(container)).toHaveNoViolations();
  });

  it("State 4: stale consent version (treated as no consent) — no axe violations", async () => {
    const { container } = renderStaleVersionState();
    expect(await axe(container)).toHaveNoViolations();
  });

  it("State 5: consent revoked (null consent fields with Gmail-derived) — no axe violations", async () => {
    const { container } = render(
      <SpensaAiConsentCard
        consentAt={null}
        consentVersion={null}
        currentVersion={CURRENT_VERSION}
        hasGmailDerivedTransactions={true}
      />,
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it("State 6: Gmail disconnected but prior consent exists (no Gmail-derived, consent present) — no axe violations", async () => {
    const { container } = render(
      <SpensaAiConsentCard
        consentAt="2026-12-21T10:00:00Z"
        consentVersion={CURRENT_VERSION}
        currentVersion={CURRENT_VERSION}
        hasGmailDerivedTransactions={false}
      />,
    );
    expect(await axe(container)).toHaveNoViolations();
  });
});

// ─── Keyboard and semantic accessibility ─────────────────────────────────────

describe("<SpensaAiConsentCard> — keyboard and semantic accessibility", () => {
  it("grant button has accessible name and role button", () => {
    renderGrantState();
    const btn = screen.getByRole("button", { name: /grant spensa consent/i });
    expect(btn).toBeInTheDocument();
    expect(btn).toBeEnabled();
  });

  it("revoke button has accessible name and role button", () => {
    renderConsentGrantedState();
    const btn = screen.getByRole("button", { name: /revoke/i });
    expect(btn).toBeInTheDocument();
    expect(btn).toBeEnabled();
  });

  it("grant button is keyboard reachable via Tab", async () => {
    const user = userEvent.setup();
    renderGrantState();
    await user.tab();
    const focused = document.activeElement;
    expect(focused?.getAttribute("role") === "button" || focused?.tagName === "BUTTON").toBe(true);
  });

  it("revoke button in no-active-data state has accessible name", () => {
    renderNoActiveDataRevokeState();
    expect(
      screen.getByRole("button", { name: /revoke spensa consent for gmail data/i }),
    ).toBeInTheDocument();
  });

  it("grant button becomes disabled while pending and shows loading label", async () => {
    const user = userEvent.setup();
    vi.mocked(grantSpensaAiConsentAction).mockImplementation(
      () => new Promise(() => {}),
    );
    renderGrantState();
    const btn = screen.getByRole("button", { name: /grant spensa consent/i });
    await user.click(btn);
    await waitFor(() => expect(btn).toBeDisabled());
    expect(btn).toHaveTextContent(/Granting/i);
  });

  it("revoke button becomes disabled while pending and shows loading label", async () => {
    const user = userEvent.setup();
    vi.mocked(revokeSpensaAiConsentAction).mockImplementation(
      () => new Promise(() => {}),
    );
    renderConsentGrantedState();
    const btn = screen.getByRole("button", { name: /revoke/i });
    await user.click(btn);
    await waitFor(() => expect(btn).toBeDisabled());
    expect(btn).toHaveTextContent(/Revoking/i);
  });
});

// ─── Disclosure wording ───────────────────────────────────────────────────────

describe("<SpensaAiConsentCard> — disclosure content", () => {
  it("grant state: explains Spensa needs consent first, then what the AI provider receives and never receives", () => {
    renderGrantState();
    expect(screen.getByText(/Spensa\s+needs your consent before it can run/i)).toBeInTheDocument();
    expect(screen.getByText(/After you grant consent, your AI provider receives/i)).toBeInTheDocument();
    expect(screen.getByText(/What your AI provider never receives/i)).toBeInTheDocument();
  });

  it("grant state: mentions BYOK does not grant consent", () => {
    renderGrantState();
    expect(
      screen.getByText(/Connecting your AI provider key alone does not grant this consent/i),
    ).toBeInTheDocument();
  });

  it("consent-granted state: scopes consent to aggregate figures only (no unbacked receipt-consent claim)", () => {
    renderConsentGrantedState();
    expect(screen.getByText(/This consent covers aggregate figures only/i)).toBeInTheDocument();
    expect(document.body.textContent ?? "").not.toMatch(
      /Receipt and attachment processing requires separate consent/i,
    );
  });

  it("consent-granted state: says revocation pauses Spensa while Gmail-derived transactions remain", () => {
    renderConsentGrantedState();
    expect(
      screen.getByText(/Revoking consent pauses Spensa until you grant consent again/i),
    ).toBeInTheDocument();
  });

  it("stale consent version: asks the user to review and grant consent again", () => {
    renderStaleVersionState();
    expect(screen.getByText(/Our Gmail data disclosure has changed/i)).toBeInTheDocument();
  });

  it("grant state: explains consent is revocable", () => {
    renderGrantState();
    expect(screen.getByText(/revoke it at any time/i)).toBeInTheDocument();
  });

  it("consent-granted state: mentions historical conversation behavior on revoke", () => {
    renderConsentGrantedState();
    expect(
      screen.getByText(/existing Spensa conversation history is not automatically deleted/i),
    ).toBeInTheDocument();
  });

  it("no-active-data revoke state: mentions historical conversation behavior on revoke", () => {
    renderNoActiveDataRevokeState();
    expect(
      screen.getByText(/existing Spensa conversation history is not automatically deleted/i),
    ).toBeInTheDocument();
  });

  it("consent-granted state: mentions BYOK does not grant consent", () => {
    renderConsentGrantedState();
    expect(
      screen.getByText(/Connecting your AI provider alone does not grant this consent/i),
    ).toBeInTheDocument();
  });

  it("consent-granted state: mentions provider types (Gemini, OpenAI, Anthropic)", () => {
    renderConsentGrantedState();
    expect(screen.getByText(/Gemini, OpenAI, or Anthropic/i)).toBeInTheDocument();
  });
});

// ─── Interaction and state transitions ───────────────────────────────────────

describe("<SpensaAiConsentCard> — state transitions", () => {
  it("clicking grant shows the revoke button after action resolves", async () => {
    const user = userEvent.setup();
    vi.mocked(grantSpensaAiConsentAction).mockResolvedValue(undefined);
    renderGrantState();
    await user.click(screen.getByRole("button", { name: /grant spensa consent/i }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /revoke/i })).toBeInTheDocument(),
    );
  });

  it("clicking revoke from granted state hides the revoke button", async () => {
    const user = userEvent.setup();
    vi.mocked(revokeSpensaAiConsentAction).mockResolvedValue(undefined);
    renderConsentGrantedState();
    await user.click(screen.getByRole("button", { name: /revoke/i }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /revoke consent/i })).not.toBeInTheDocument(),
    );
  });

  it("clicking revoke from no-active-data state transitions to else-branch state", async () => {
    const user = userEvent.setup();
    vi.mocked(revokeSpensaAiConsentAction).mockResolvedValue(undefined);
    renderNoActiveDataRevokeState();
    await user.click(screen.getByRole("button", { name: /revoke spensa consent for gmail data/i }));
    // After revoke, localConsentAt is cleared → else branch renders "Revoke previously granted" button
    // The card stays visible until server revalidation removes it.
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /revoke previously granted spensa consent/i }),
      ).toBeInTheDocument(),
    );
  });
});
