import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "jest-axe";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { InstitutionPicker } from "./institution-picker";

type InstitutionResult = {
  id: string;
  name: string;
  country: string;
  type: string;
  logoUrl: string | null;
  logoDomain: string | null;
  verified: boolean;
};

beforeAll(() => {
  global.fetch = vi.fn();
});

beforeEach(() => {
  (global.fetch as ReturnType<typeof vi.fn>).mockReset();
  (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
    json: async () => ({ results: [] }),
  });
});

afterAll(() => {
  vi.restoreAllMocks();
});

function ControlledPicker({
  initialValue = "",
  onChange: externalOnChange,
  onLogoUrl,
  disabled,
  required,
}: {
  initialValue?: string;
  onChange?: (v: string) => void;
  onLogoUrl?: (url: string | null) => void;
  disabled?: boolean;
  required?: boolean;
}) {
  const [value, setValue] = useState(initialValue);
  return (
    <InstitutionPicker
      id="inst"
      value={value}
      onChange={(v) => {
        setValue(v);
        externalOnChange?.(v);
      }}
      onLogoUrl={onLogoUrl}
      disabled={disabled}
      required={required}
    />
  );
}

function mockFetchWithResults(results: InstitutionResult[]) {
  (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
    json: async () => ({ results }),
  });
}

const HDFC_RESULT: InstitutionResult = {
  id: "hdfc",
  name: "HDFC Bank",
  country: "IN",
  type: "bank",
  logoUrl: "https://img.logo.dev/hdfcbank.com",
  logoDomain: "hdfcbank.com",
  verified: true,
};

const SBI_RESULT: InstitutionResult = {
  id: "sbi",
  name: "SBI",
  country: "IN",
  type: "bank",
  logoUrl: null,
  logoDomain: "sbi.co.in",
  verified: true,
};

describe("<InstitutionPicker> — ARIA structure", () => {
  it("renders an input with combobox role", () => {
    render(<ControlledPicker />);
    expect(screen.getByRole("combobox")).toBeInTheDocument();
  });

  it("combobox has aria-expanded=false when no suggestions are shown", () => {
    render(<ControlledPicker />);
    expect(screen.getByRole("combobox")).toHaveAttribute("aria-expanded", "false");
  });

  it("combobox has aria-autocomplete=list", () => {
    render(<ControlledPicker />);
    expect(screen.getByRole("combobox")).toHaveAttribute("aria-autocomplete", "list");
  });

  it("combobox aria-controls points to the listbox id", () => {
    render(<ControlledPicker />);
    expect(screen.getByRole("combobox")).toHaveAttribute("aria-controls", "inst-listbox");
  });

  it("passes accessibility check in empty state", async () => {
    const { container } = render(<ControlledPicker />);
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe("<InstitutionPicker> — typing and search", () => {
  it("calls onChange when user types", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<ControlledPicker onChange={onChange} />);
    await user.type(screen.getByRole("combobox"), "HDFC");
    const lastArg = onChange.mock.calls[onChange.mock.calls.length - 1]![0];
    expect(lastArg).toBe("HDFC");
  });

  it("fires a fetch to the institutions search endpoint after debounce", async () => {
    const user = userEvent.setup();
    render(<ControlledPicker />);
    await user.type(screen.getByRole("combobox"), "Axis");
    await waitFor(
      () => expect(global.fetch).toHaveBeenCalledWith(expect.stringContaining("/api/institutions/search?q=Axis")),
      { timeout: 1000 },
    );
  });

  it("shows the listbox with suggestions when the API returns results", async () => {
    mockFetchWithResults([HDFC_RESULT]);
    const user = userEvent.setup();
    render(<ControlledPicker />);
    await user.type(screen.getByRole("combobox"), "HDFC");
    await waitFor(() => expect(screen.getByRole("listbox")).toBeInTheDocument(), { timeout: 1000 });
    expect(screen.getByRole("option", { name: /HDFC Bank/i })).toBeInTheDocument();
  });

  it("does not show the listbox before any value is typed", () => {
    render(<ControlledPicker />);
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("free text typed without selecting a suggestion is preserved as the institution value", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<ControlledPicker onChange={onChange} />);
    await user.type(screen.getByRole("combobox"), "My Local Bank");
    const lastArg = onChange.mock.calls[onChange.mock.calls.length - 1]![0];
    expect(lastArg).toBe("My Local Bank");
  });
});

describe("<InstitutionPicker> — suggestion selection", () => {
  it("clicking a suggestion calls onChange with the institution name", async () => {
    mockFetchWithResults([HDFC_RESULT]);
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<ControlledPicker onChange={onChange} />);
    await user.type(screen.getByRole("combobox"), "HDFC");
    await waitFor(() => screen.getByRole("listbox"), { timeout: 1000 });
    await user.click(screen.getByRole("option", { name: /HDFC Bank/i }));
    expect(onChange).toHaveBeenCalledWith("HDFC Bank");
  });

  it("clicking a suggestion with a logo calls onLogoUrl with the logo URL", async () => {
    mockFetchWithResults([HDFC_RESULT]);
    const user = userEvent.setup();
    const onLogoUrl = vi.fn();
    render(<ControlledPicker onLogoUrl={onLogoUrl} />);
    await user.type(screen.getByRole("combobox"), "HDFC");
    await waitFor(() => screen.getByRole("listbox"), { timeout: 1000 });
    await user.click(screen.getByRole("option", { name: /HDFC Bank/i }));
    expect(onLogoUrl).toHaveBeenCalledWith(HDFC_RESULT.logoUrl);
  });

  it("clicking a suggestion without a logo calls onLogoUrl(null)", async () => {
    mockFetchWithResults([SBI_RESULT]);
    const user = userEvent.setup();
    const onLogoUrl = vi.fn();
    render(<ControlledPicker onLogoUrl={onLogoUrl} />);
    await user.type(screen.getByRole("combobox"), "SBI");
    await waitFor(() => screen.getByRole("listbox"), { timeout: 1000 });
    await user.click(screen.getByRole("option", { name: /SBI/i }));
    expect(onLogoUrl).toHaveBeenCalledWith(null);
  });

  it("selecting a suggestion closes the listbox", async () => {
    mockFetchWithResults([HDFC_RESULT]);
    const user = userEvent.setup();
    render(<ControlledPicker />);
    await user.type(screen.getByRole("combobox"), "HDFC");
    await waitFor(() => screen.getByRole("listbox"), { timeout: 1000 });
    await user.click(screen.getByRole("option", { name: /HDFC Bank/i }));
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });
});

describe("<InstitutionPicker> — keyboard navigation", () => {
  it("ArrowDown highlights the first suggestion (aria-selected=true)", async () => {
    mockFetchWithResults([HDFC_RESULT]);
    const user = userEvent.setup();
    render(<ControlledPicker />);
    await user.type(screen.getByRole("combobox"), "HDFC");
    await waitFor(() => screen.getByRole("listbox"), { timeout: 1000 });
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("option", { name: /HDFC Bank/i })).toHaveAttribute("aria-selected", "true");
  });

  it("pressing Enter on a highlighted suggestion confirms the selection", async () => {
    mockFetchWithResults([HDFC_RESULT]);
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<ControlledPicker onChange={onChange} />);
    await user.type(screen.getByRole("combobox"), "HDFC");
    await waitFor(() => screen.getByRole("listbox"), { timeout: 1000 });
    await user.keyboard("{ArrowDown}");
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledWith("HDFC Bank");
  });

  it("pressing Escape closes the suggestions dropdown without selecting", async () => {
    mockFetchWithResults([HDFC_RESULT]);
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<ControlledPicker onChange={onChange} />);
    await user.type(screen.getByRole("combobox"), "HDFC");
    await waitFor(() => screen.getByRole("listbox"), { timeout: 1000 });
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalledWith("HDFC Bank");
  });
});

describe("<InstitutionPicker> — clear button", () => {
  it("shows a clear button when the input has a value", () => {
    render(<ControlledPicker initialValue="HDFC Bank" />);
    expect(screen.getByRole("button", { name: /clear institution/i })).toBeInTheDocument();
  });

  it("does not show a clear button when the input is empty", () => {
    render(<ControlledPicker />);
    expect(screen.queryByRole("button", { name: /clear institution/i })).not.toBeInTheDocument();
  });

  it("clicking clear calls onChange with an empty string", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<ControlledPicker initialValue="HDFC Bank" onChange={onChange} />);
    await user.click(screen.getByRole("button", { name: /clear institution/i }));
    expect(onChange).toHaveBeenCalledWith("");
  });

  it("clicking clear calls onLogoUrl(null)", async () => {
    const user = userEvent.setup();
    const onLogoUrl = vi.fn();
    render(<ControlledPicker initialValue="HDFC Bank" onLogoUrl={onLogoUrl} />);
    await user.click(screen.getByRole("button", { name: /clear institution/i }));
    expect(onLogoUrl).toHaveBeenCalledWith(null);
  });

  it("clear button is not visible when disabled", () => {
    render(<ControlledPicker initialValue="HDFC Bank" disabled />);
    expect(screen.queryByRole("button", { name: /clear institution/i })).not.toBeInTheDocument();
  });
});
