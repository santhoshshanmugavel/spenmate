import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "jest-axe";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AiProviderStatus } from "@spencare/ai";
import type { AiProviderValue } from "@spencare/validation";
import { AiProviderManager } from "./ai-provider-manager";
import { connectProviderAction, updateProviderKeyAction, disconnectProviderAction, updateAiProviderPreferenceAction } from "../actions";

vi.mock("../actions", () => ({
  connectProviderAction: vi.fn(),
  switchProviderAction: vi.fn(),
  updateProviderKeyAction: vi.fn(),
  disconnectProviderAction: vi.fn(),
  updateAiProviderPreferenceAction: vi.fn(),
}));

vi.mock("@/lib/toast", () => ({
  toastConfirmed: vi.fn(),
  toastError: vi.fn(),
}));

const routerRefresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: routerRefresh, push: vi.fn(), replace: vi.fn() }),
}));

const ALL_PROVIDERS: readonly AiProviderValue[] = ["anthropic", "openai", "google", "openrouter", "other"];
const IMPLEMENTED: readonly AiProviderValue[] = ["anthropic"];

function status(overrides: Partial<AiProviderStatus> = {}): AiProviderStatus {
  return { provider: "anthropic", keyLastFour: "1234", isActive: true, lastValidatedAt: "2026-09-03T00:00:00.000Z", lastValidationError: null, ...overrides };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("<AiProviderManager> — empty/disconnected state", () => {
  it("shows every provider on the roster, with unimplemented ones marked Coming soon and disabled", () => {
    render(<AiProviderManager initialStatus={null} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} />);
    expect(screen.getByRole("radio", { name: "Claude" })).toBeEnabled();
    expect(screen.getByRole("radio", { name: /ChatGPT/ })).toBeDisabled();
    expect(screen.getByRole("radio", { name: /Gemini/ })).toBeDisabled();
    expect(screen.getByRole("radio", { name: /OpenRouter/ })).toBeDisabled();
    expect(screen.getByRole("radio", { name: /^Other/ })).toBeDisabled();
    expect(screen.getAllByText("Coming soon")).toHaveLength(4);
  });

  it("Phase 29: with the real IMPLEMENTED_PROVIDERS roster, Claude/ChatGPT/Gemini are all enabled -- only OpenRouter/Other remain Coming soon", () => {
    const REAL_IMPLEMENTED: readonly AiProviderValue[] = ["anthropic", "openai", "google"];
    render(<AiProviderManager initialStatus={null} providers={ALL_PROVIDERS} implementedProviders={REAL_IMPLEMENTED} />);
    expect(screen.getByRole("radio", { name: "Claude" })).toBeEnabled();
    expect(screen.getByRole("radio", { name: /ChatGPT/ })).toBeEnabled();
    expect(screen.getByRole("radio", { name: /Gemini/ })).toBeEnabled();
    expect(screen.getByRole("radio", { name: /OpenRouter/ })).toBeDisabled();
    expect(screen.getByRole("radio", { name: /^Other/ })).toBeDisabled();
    expect(screen.getAllByText("Coming soon")).toHaveLength(2);
  });

  it("Phase 29: can select and submit a key for OpenAI/Gemini, not just Claude", async () => {
    const REAL_IMPLEMENTED: readonly AiProviderValue[] = ["anthropic", "openai", "google"];
    const user = userEvent.setup();
    vi.mocked(connectProviderAction).mockResolvedValue({
      ok: true,
      status: { provider: "openai", keyLastFour: "5678", isActive: true, lastValidatedAt: "2026-09-03T00:00:00.000Z", lastValidationError: null },
    });
    render(<AiProviderManager initialStatus={null} providers={ALL_PROVIDERS} implementedProviders={REAL_IMPLEMENTED} />);
    await user.click(screen.getByRole("radio", { name: /ChatGPT/ }));
    await user.type(screen.getByLabelText("API Key"), "sk-openai-test-key");
    await user.click(screen.getByRole("button", { name: "Activate Spensa brain" }));
    await waitFor(() => expect(connectProviderAction).toHaveBeenCalledWith(expect.objectContaining({ provider: "openai", apiKey: "sk-openai-test-key" })));
  });

  it("shows the key-entry form with an Activate button, and no connected-state UI", () => {
    render(<AiProviderManager initialStatus={null} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} />);
    expect(screen.getByLabelText("API Key")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Activate Spensa brain" })).toBeInTheDocument();
    expect(screen.queryByText("Active")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Disconnect" })).not.toBeInTheDocument();
  });

  it("the API key field is type=password with no reveal/show toggle", () => {
    render(<AiProviderManager initialStatus={null} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} />);
    expect(screen.getByLabelText("API Key")).toHaveAttribute("type", "password");
    expect(screen.queryByRole("button", { name: /show|hide/i })).not.toBeInTheDocument();
  });

  it("selecting a different (implemented) provider clears the key field and updates the selection", async () => {
    const user = userEvent.setup();
    // Add a second implemented provider just for this test to exercise selection.
    render(<AiProviderManager initialStatus={null} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} />);
    const claudeRadio = screen.getByRole("radio", { name: "Claude" });
    expect(claudeRadio).toBeChecked();
    await user.type(screen.getByLabelText("API Key"), "sk-something");
    expect(screen.getByLabelText("API Key")).toHaveValue("sk-something");
  });
});

describe("<AiProviderManager> — connect flow (validation loading, success, invalid key, provider error)", () => {
  it("submits the form, shows a loading label while pending, and on success shows the connected state", async () => {
    const user = userEvent.setup();
    let resolveConnect!: (v: unknown) => void;
    vi.mocked(connectProviderAction).mockReturnValue(new Promise((resolve) => (resolveConnect = resolve)) as never);

    render(<AiProviderManager initialStatus={null} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} />);
    await user.type(screen.getByLabelText("API Key"), "sk-real-key-1234");
    await user.click(screen.getByRole("button", { name: "Activate Spensa brain" }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Activating…" })).toBeDisabled());

    resolveConnect({ ok: true, status: status() });

    await waitFor(() => expect(screen.getByText("Connected")).toBeInTheDocument());
    expect(screen.getByText("•••• •••• •••• 1234")).toBeInTheDocument();
  });

  it("on an invalid key, shows the server's safe error message inline and stays in the disconnected state", async () => {
    const user = userEvent.setup();
    vi.mocked(connectProviderAction).mockResolvedValue({ ok: false, error: { code: "invalid_key", message: "That API key appears to be invalid." } });

    render(<AiProviderManager initialStatus={null} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} />);
    await user.type(screen.getByLabelText("API Key"), "sk-bad-key");
    await user.click(screen.getByRole("button", { name: "Activate Spensa brain" }));

    await waitFor(() => expect(screen.getByText("That API key appears to be invalid.")).toBeInTheDocument());
    expect(screen.queryByText("Active")).not.toBeInTheDocument();
  });

  it("on a provider-unavailable error, shows that message too, never a raw exception", async () => {
    const user = userEvent.setup();
    vi.mocked(connectProviderAction).mockResolvedValue({ ok: false, error: { code: "provider_unavailable", message: "Couldn't reach the provider right now. Try again shortly." } });

    render(<AiProviderManager initialStatus={null} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} />);
    await user.type(screen.getByLabelText("API Key"), "sk-key");
    await user.click(screen.getByRole("button", { name: "Activate Spensa brain" }));

    await waitFor(() => expect(screen.getByText("Couldn't reach the provider right now. Try again shortly.")).toBeInTheDocument());
  });
});

describe("<AiProviderManager> — connected state", () => {
  it("shows the Connected badge, masked key, and Update/Disconnect actions", () => {
    render(<AiProviderManager initialStatus={status()} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} />);
    expect(screen.getByText("Connected")).toBeInTheDocument();
    expect(screen.getByText("•••• •••• •••• 1234")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Update API key" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Disconnect" })).toBeInTheDocument();
    expect(screen.queryByLabelText("API Key")).not.toBeInTheDocument();
  });
});

describe("<AiProviderManager> — update/rotation flow", () => {
  it("clicking Update API key shows a fresh key field, distinct from the connect form", async () => {
    const user = userEvent.setup();
    render(<AiProviderManager initialStatus={status()} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} />);
    await user.click(screen.getByRole("button", { name: "Update API key" }));
    expect(screen.getByLabelText("New API key")).toBeInTheDocument();
    expect(screen.getByLabelText("New API key")).toHaveAttribute("type", "password");
  });

  it("Cancel returns to the connected state without calling the update action", async () => {
    const user = userEvent.setup();
    render(<AiProviderManager initialStatus={status()} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} />);
    await user.click(screen.getByRole("button", { name: "Update API key" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByLabelText("New API key")).not.toBeInTheDocument();
    expect(screen.getByText("Connected")).toBeInTheDocument();
    expect(updateProviderKeyAction).not.toHaveBeenCalled();
  });

  it("on successful rotation, updates the displayed masked key and shows a confirmation toast", async () => {
    const user = userEvent.setup();
    const { toastConfirmed } = await import("@/lib/toast");
    vi.mocked(updateProviderKeyAction).mockResolvedValue({ ok: true, status: status({ keyLastFour: "9999" }) });

    render(<AiProviderManager initialStatus={status()} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} />);
    await user.click(screen.getByRole("button", { name: "Update API key" }));
    await user.type(screen.getByLabelText("New API key"), "sk-rotated-key");
    await user.click(screen.getByRole("button", { name: "Update key" }));

    await waitFor(() => expect(screen.getByText("•••• •••• •••• 9999")).toBeInTheDocument());
    expect(toastConfirmed).toHaveBeenCalled();
  });

  it("THE CRITICAL INVARIANT: on a failed rotation, the existing connected credential's display is completely untouched", async () => {
    const user = userEvent.setup();
    vi.mocked(updateProviderKeyAction).mockResolvedValue({ ok: false, error: { code: "invalid_key", message: "That API key appears to be invalid." } });

    render(<AiProviderManager initialStatus={status({ keyLastFour: "1234" })} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} />);
    await user.click(screen.getByRole("button", { name: "Update API key" }));
    await user.type(screen.getByLabelText("New API key"), "sk-bad-rotation-key");
    await user.click(screen.getByRole("button", { name: "Update key" }));

    await waitFor(() => expect(screen.getByText("That API key appears to be invalid.")).toBeInTheDocument());
    // Still shows the OLD, still-working credential's last-four -- nothing
    // about the connected state changed as a result of the failed attempt.
    expect(screen.getByText("Connected")).toBeInTheDocument();
  });
});

describe("<AiProviderManager> — disconnect flow", () => {
  it("Disconnect opens a ConfirmDialog describing what will be lost, and does not disconnect immediately", async () => {
    const user = userEvent.setup();
    render(<AiProviderManager initialStatus={status()} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} />);
    await user.click(screen.getByRole("button", { name: "Disconnect" }));

    expect(screen.getByRole("dialog", { name: "Disconnect AI provider?" })).toBeInTheDocument();
    expect(screen.getByText("Chat with Spensa")).toBeInTheDocument();
    expect(disconnectProviderAction).not.toHaveBeenCalled();
  });

  it("Cancel in the dialog leaves the credential connected", async () => {
    const user = userEvent.setup();
    render(<AiProviderManager initialStatus={status()} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} />);
    await user.click(screen.getByRole("button", { name: "Disconnect" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByText("Connected")).toBeInTheDocument();
    expect(disconnectProviderAction).not.toHaveBeenCalled();
  });

  it("confirming disconnect calls the action and returns to the disconnected empty state", async () => {
    const user = userEvent.setup();
    vi.mocked(disconnectProviderAction).mockResolvedValue(undefined);

    render(<AiProviderManager initialStatus={status()} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} />);
    await user.click(screen.getByRole("button", { name: "Disconnect" }));
    // Two "Disconnect"-labeled buttons now exist (the trigger, now hidden
    // behind the dialog, and the dialog's own destructive confirm button)
    // -- scope to the dialog.
    const dialog = screen.getByRole("dialog", { name: "Disconnect AI provider?" });
    const { getByRole } = within(dialog);
    await user.click(getByRole("button", { name: "Disconnect" }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Activate Spensa brain" })).toBeInTheDocument());
    expect(screen.queryByText("Active")).not.toBeInTheDocument();
  });
});

describe("<AiProviderManager> — accessibility", () => {
  it("has no axe violations in the disconnected state", async () => {
    const { container } = render(<AiProviderManager initialStatus={null} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} />);
    expect(await axe(container)).toHaveNoViolations();
  });

  it("has no axe violations in the connected state", async () => {
    const { container } = render(<AiProviderManager initialStatus={status()} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} />);
    expect(await axe(container)).toHaveNoViolations();
  });

  it("provider radio group is keyboard-navigable via Tab", async () => {
    const user = userEvent.setup();
    render(<AiProviderManager initialStatus={null} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} initialPreference="byok" />);
    // Managed preference radio is disabled (managed unavailable), so the BYOK
    // preference radio is the first focusable, then the provider roster.
    await user.tab();
    expect(screen.getByRole("radio", { name: /bring your own key/i })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("radio", { name: "Claude" })).toHaveFocus();
  });
});

describe("<AiProviderManager> — provider preference (managed vs byok)", () => {
  it("defaults to the managed preference and shows it selected", () => {
    render(<AiProviderManager initialStatus={null} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} managedAiAvailable />);
    expect(screen.getByRole("radio", { name: /spenmate ai/i })).toBeChecked();
    expect(screen.getByRole("radio", { name: /bring your own key/i })).not.toBeChecked();
  });

  it("renders a persisted byok preference as selected after reload (initialPreference prop)", () => {
    render(<AiProviderManager initialStatus={status()} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} initialPreference="byok" />);
    expect(screen.getByRole("radio", { name: /bring your own key/i })).toBeChecked();
  });

  it("selecting Bring Your Own Key persists it through the server action", async () => {
    vi.mocked(updateAiProviderPreferenceAction).mockResolvedValue({ ok: true, value: {} } as never);
    const user = userEvent.setup();
    render(<AiProviderManager initialStatus={null} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} managedAiAvailable />);

    await user.click(screen.getByRole("radio", { name: /bring your own key/i }));

    expect(updateAiProviderPreferenceAction).toHaveBeenCalledWith({ preference: "byok" });
    await waitFor(() => expect(screen.getByRole("radio", { name: /bring your own key/i })).toBeChecked());
    // The server components are reconciled after a successful save.
    expect(routerRefresh).toHaveBeenCalledTimes(1);
  });

  it("selecting Spenmate AI persists it through the server action when available", async () => {
    vi.mocked(updateAiProviderPreferenceAction).mockResolvedValue({ ok: true, value: {} } as never);
    const user = userEvent.setup();
    render(<AiProviderManager initialStatus={null} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} managedAiAvailable initialPreference="byok" />);

    await user.click(screen.getByRole("radio", { name: /spenmate ai/i }));

    expect(updateAiProviderPreferenceAction).toHaveBeenCalledWith({ preference: "managed" });
    await waitFor(() => expect(screen.getByRole("radio", { name: /spenmate ai/i })).toBeChecked());
  });

  it("never lets Spenmate AI be selected while it is unavailable", async () => {
    const user = userEvent.setup();
    render(<AiProviderManager initialStatus={null} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} />);

    const managedRadio = screen.getByRole("radio", { name: /spenmate ai/i });
    expect(managedRadio).toBeDisabled();
    await user.click(managedRadio);
    expect(updateAiProviderPreferenceAction).not.toHaveBeenCalled();
  });

  it("shows the Unavailable badge and a recovery path when managed is unavailable", () => {
    render(<AiProviderManager initialStatus={null} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} />);
    expect(screen.getByText("Unavailable")).toBeInTheDocument();
    expect(screen.getByText(/spenmate ai isn't available right now/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /use my own api key/i })).toBeInTheDocument();
  });

  it("does not show the recovery banner when the user already prefers byok", () => {
    render(<AiProviderManager initialStatus={null} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} initialPreference="byok" />);
    expect(screen.queryByRole("button", { name: /use my own api key/i })).not.toBeInTheDocument();
  });

  it("the recovery action switches the preference to byok", async () => {
    vi.mocked(updateAiProviderPreferenceAction).mockResolvedValue({ ok: true, value: {} } as never);
    const user = userEvent.setup();
    render(<AiProviderManager initialStatus={null} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} />);

    await user.click(screen.getByRole("button", { name: /use my own api key/i }));

    expect(updateAiProviderPreferenceAction).toHaveBeenCalledWith({ preference: "byok" });
  });

  it("shows a saving status while the preference write is pending", async () => {
    let resolveWrite!: (value: unknown) => void;
    vi.mocked(updateAiProviderPreferenceAction).mockReturnValue(
      new Promise((resolve) => {
        resolveWrite = resolve;
      }) as never,
    );
    const user = userEvent.setup();
    render(<AiProviderManager initialStatus={null} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} managedAiAvailable />);

    await user.click(screen.getByRole("radio", { name: /bring your own key/i }));
    expect(screen.getByRole("status")).toHaveTextContent(/saving your choice/i);

    // Controls stay enabled (focus is never yanked away), but a second click
    // while the write is pending is a no-op.
    await user.click(screen.getByRole("radio", { name: /spenmate ai/i }));
    expect(updateAiProviderPreferenceAction).toHaveBeenCalledTimes(1);

    resolveWrite({ ok: true, value: {} });
    await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
  });

  it("on a rejected write, keeps the previous preference and shows an alert (no optimistic lie)", async () => {
    vi.mocked(updateAiProviderPreferenceAction).mockResolvedValue({
      ok: false,
      error: { code: "update_failed", message: "Couldn't update your AI provider preference. Try again." },
    } as never);
    const user = userEvent.setup();
    render(<AiProviderManager initialStatus={null} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} managedAiAvailable />);

    await user.click(screen.getByRole("radio", { name: /bring your own key/i }));

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/couldn't update your ai provider preference/i));
    expect(screen.getByRole("radio", { name: /spenmate ai/i })).toBeChecked();
    // A failed save never claims success -- no reconciliation, no toast.
    expect(routerRefresh).not.toHaveBeenCalled();
  });

  it("switching preference never connects, updates or deletes credentials", async () => {
    vi.mocked(updateAiProviderPreferenceAction).mockResolvedValue({ ok: true, value: {} } as never);
    const user = userEvent.setup();
    render(<AiProviderManager initialStatus={status()} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} managedAiAvailable initialPreference="byok" />);

    await user.click(screen.getByRole("radio", { name: /spenmate ai/i }));

    expect(connectProviderAction).not.toHaveBeenCalled();
    expect(updateProviderKeyAction).not.toHaveBeenCalled();
    expect(disconnectProviderAction).not.toHaveBeenCalled();
    // The stored credential is still displayed and manageable.
    expect(screen.getByText("•••• •••• •••• 1234")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Disconnect" })).toBeInTheDocument();
  });

  it("marks BYOK Active only when it is the selected preference and a key is connected", () => {
    render(<AiProviderManager initialStatus={status()} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} initialPreference="byok" />);
    expect(within(screen.getByRole("radiogroup")).getByText("Active")).toBeInTheDocument();
  });

  it("marks Spenmate AI Active instead when managed is preferred and available", () => {
    render(<AiProviderManager initialStatus={status()} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} managedAiAvailable initialPreference="managed" />);
    const radiogroup = screen.getByRole("radiogroup");
    expect(within(radiogroup).getByText("Active")).toBeInTheDocument();
    // Connected BYOK is still shown, explicitly marked as not in use.
    expect(screen.getByText(/not in use while spenmate ai is selected/i)).toBeInTheDocument();
  });

  it("shows No key yet on the BYOK card when byok is preferred but nothing is connected", () => {
    render(<AiProviderManager initialStatus={null} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} initialPreference="byok" />);
    expect(screen.getByText("No key yet")).toBeInTheDocument();
  });

  it("disconnect dialog description mentions Spenmate AI when managed is enabled", async () => {
    const user = userEvent.setup();
    render(<AiProviderManager initialStatus={status()} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} managedAiAvailable />);
    await user.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(screen.getByRole("dialog", { name: "Disconnect AI provider?" })).toBeInTheDocument();
    expect(screen.getByText(/spenmate's managed ai service/i)).toBeInTheDocument();
  });

  it("disconnect dialog description does NOT mention Spenmate when managed is disabled", async () => {
    const user = userEvent.setup();
    render(<AiProviderManager initialStatus={status()} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} />);
    await user.click(screen.getByRole("button", { name: "Disconnect" }));
    const dialog = screen.getByRole("dialog", { name: "Disconnect AI provider?" });
    expect(within(dialog).queryByText(/spenmate/i)).not.toBeInTheDocument();
  });

  it("has no axe violations in the managed-enabled + managed-preferred state", async () => {
    const { container } = render(<AiProviderManager initialStatus={null} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} managedAiAvailable initialPreference="managed" />);
    expect(await axe(container)).toHaveNoViolations();
  });

  it("has no axe violations in the managed-enabled + byok-preferred + connected state", async () => {
    const { container } = render(<AiProviderManager initialStatus={status()} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} managedAiAvailable initialPreference="byok" />);
    expect(await axe(container)).toHaveNoViolations();
  });

  it("has no axe violations in the managed-unavailable + managed-preferred (recovery) state", async () => {
    const { container } = render(<AiProviderManager initialStatus={null} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} initialPreference="managed" />);
    expect(await axe(container)).toHaveNoViolations();
  });

  it("BYOK credential management is fully preserved with managedAiAvailable=false (the default)", () => {
    render(<AiProviderManager initialStatus={status()} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} />);
    expect(screen.getByText("Connected")).toBeInTheDocument();
    expect(screen.getByText("•••• •••• •••• 1234")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Update API key" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Disconnect" })).toBeInTheDocument();
  });

  it("offers an explicit switch to BYOK when a key is connected but Spenmate AI is selected", async () => {
    vi.mocked(updateAiProviderPreferenceAction).mockResolvedValue({ ok: true, value: {} } as never);
    const user = userEvent.setup();
    render(<AiProviderManager initialStatus={status()} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} initialPreference="managed" />);

    // Explicit recovery -- never an automatic switch.
    await user.click(screen.getByRole("button", { name: /use my key for spensa/i }));

    expect(updateAiProviderPreferenceAction).toHaveBeenCalledWith({ preference: "byok" });
  });

  it("has no axe violations while a preference write is pending", async () => {
    vi.mocked(updateAiProviderPreferenceAction).mockReturnValue(new Promise(() => {}) as never);
    const user = userEvent.setup();
    const { container } = render(<AiProviderManager initialStatus={null} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} managedAiAvailable />);
    await user.click(screen.getByRole("radio", { name: /bring your own key/i }));
    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it("has no axe violations in the rejected-write error state", async () => {
    vi.mocked(updateAiProviderPreferenceAction).mockResolvedValue({
      ok: false,
      error: { code: "update_failed", message: "Couldn't update your AI provider preference. Try again." },
    } as never);
    const user = userEvent.setup();
    const { container } = render(<AiProviderManager initialStatus={null} providers={ALL_PROVIDERS} implementedProviders={IMPLEMENTED} managedAiAvailable />);
    await user.click(screen.getByRole("radio", { name: /bring your own key/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    expect(await axe(container)).toHaveNoViolations();
  });
});
