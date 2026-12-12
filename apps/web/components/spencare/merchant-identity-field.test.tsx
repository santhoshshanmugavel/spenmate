import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "jest-axe";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { MerchantIdentityField } from "./merchant-identity-field";
import { useState } from "react";

// Silence fetch in tests
beforeAll(() => {
  global.fetch = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ merchants: [] }),
  });
});
afterAll(() => {
  vi.restoreAllMocks();
});

function setup(overrides: Partial<React.ComponentProps<typeof MerchantIdentityField>> = {}) {
  const onChange = vi.fn();
  const utils = render(
    <MerchantIdentityField
      value={{ merchantId: null, rawText: "" }}
      onChange={onChange}
      placeholder="Search merchants"
      {...overrides}
    />,
  );
  return { ...utils, onChange };
}

describe("MerchantIdentityField", () => {
  it("renders an input with combobox role", () => {
    setup();
    expect(screen.getByRole("combobox")).toBeInTheDocument();
  });

  it("calls onChange when user types", async () => {
    const { onChange } = setup();
    await userEvent.type(screen.getByRole("combobox"), "Sw");
    expect(onChange).toHaveBeenCalled();
    // Last call should have rawText set
    const last = onChange.mock.calls[onChange.mock.calls.length - 1][0];
    expect(last.merchantId).toBeNull();
    expect(last.rawText).toBe("Sw");
  });

  it("shows accepted state when merchantId is set", () => {
    setup({ value: { merchantId: "abc-123", rawText: "Swiggy" } });
    expect(screen.getByText("Swiggy")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /clear merchant/i })).toBeInTheDocument();
  });

  it("clears selection when × is clicked", async () => {
    const { onChange } = setup({ value: { merchantId: "abc-123", rawText: "Swiggy" } });
    await userEvent.click(screen.getByRole("button", { name: /clear merchant/i }));
    expect(onChange).toHaveBeenCalledWith({ merchantId: null, rawText: "" });
  });

  it("is disabled when disabled prop is true", () => {
    setup({ disabled: true });
    // In accepted state disabled prevents clear; in input state input is disabled
  });

  it("shows suggestions when API returns results", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        merchants: [
          { id: "1", canonical_name: "Swiggy", entity_type: "business", verification_status: "curated", logo_url: null },
        ],
      }),
    });
    setup();
    await userEvent.type(screen.getByRole("combobox"), "Swi");
    await waitFor(() => expect(screen.getByRole("listbox")).toBeInTheDocument(), { timeout: 500 });
    expect(screen.getByRole("option", { name: /swiggy/i })).toBeInTheDocument();
  });

  it("accepts a suggestion on click", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        merchants: [
          { id: "m1", canonical_name: "Amazon", entity_type: "business", verification_status: "curated", logo_url: null },
        ],
      }),
    });
    const { onChange } = setup();
    await userEvent.type(screen.getByRole("combobox"), "Am");
    await waitFor(() => screen.getByRole("listbox"));
    await userEvent.click(screen.getByRole("option", { name: /amazon/i }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ merchantId: "m1", rawText: "Amazon" }));
  });

  it("never reuses the initial merchant logo for a newly selected merchant without a logo", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ merchants: [{ id: "unknown", canonical_name: "Unknown shop", entity_type: "business", verification_status: "curated", logo_url: null }] }),
    });
    function ControlledField() {
      const [value, setValue] = useState<{ merchantId: string | null; rawText: string }>({ merchantId: "district", rawText: "District" });
      return <MerchantIdentityField value={value} onChange={setValue} initialLogoUrl="https://example.com/district.png" />;
    }
    render(<ControlledField />);
    expect(screen.getByRole("img")).toHaveAttribute("src", "https://example.com/district.png");
    await userEvent.click(screen.getByRole("button", { name: /clear merchant/i }));
    await userEvent.type(screen.getByRole("combobox"), "Unknown");
    await userEvent.click(await screen.findByRole("option", { name: /unknown shop/i }));
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("shows a historical raw merchant logo without forcing a new identity selection", async () => {
    const { onChange } = setup({ value: { merchantId: null, rawText: "District" }, initialLogoUrl: "https://example.com/district.png" });
    expect(screen.getByRole("img")).toHaveAttribute("src", "https://example.com/district.png");
    expect(onChange).not.toHaveBeenCalled();
    await userEvent.type(screen.getByRole("combobox"), " other");
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("shows Logo.dev attribution when suggestions are present", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        merchants: [
          { id: "1", canonical_name: "Swiggy", entity_type: "business", verification_status: "curated", logo_url: null },
        ],
      }),
    });
    setup();
    await userEvent.type(screen.getByRole("combobox"), "Swi");
    await waitFor(() => screen.getByRole("listbox"), { timeout: 500 });
    const link = screen.getByRole("link", { name: /logo\.dev/i });
    expect(link).toBeInTheDocument();
    expect(link).toHaveAttribute("href", "https://logo.dev");
  });

  it("does not show Logo.dev attribution when no suggestions", async () => {
    setup();
    // No suggestions returned (default mock returns empty array)
    expect(screen.queryByRole("link", { name: /logo\.dev/i })).not.toBeInTheDocument();
  });

  it("passes accessibility check in empty state", async () => {
    const { container } = setup();
    expect(await axe(container)).toHaveNoViolations();
  });
});
