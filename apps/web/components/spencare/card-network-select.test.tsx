import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "jest-axe";
import { describe, expect, it, vi } from "vitest";
import { CARD_NETWORKS, CARD_NETWORK_META } from "@spencare/domain-core";
import { CardNetworkSelect } from "./card-network-select";

function setup(overrides: Partial<React.ComponentProps<typeof CardNetworkSelect>> = {}) {
  const onChange = vi.fn();
  render(
    <>
      <label htmlFor="network">Card network</label>
      <CardNetworkSelect id="network" value={null} onChange={onChange} {...overrides} />
    </>,
  );
  return { onChange };
}

describe("<CardNetworkSelect> — catalogue completeness", () => {
  it("exactly 14 networks are defined in CARD_NETWORKS", () => {
    expect(CARD_NETWORKS).toHaveLength(14);
  });

  it("lists all 14 networks as options in the dropdown", async () => {
    const user = userEvent.setup();
    setup();
    await user.click(screen.getByLabelText("Card network"));
    // Wait for the first option to confirm the dropdown is open
    expect(await screen.findByRole("option", { name: "Visa" })).toBeInTheDocument();
    for (const network of CARD_NETWORKS) {
      expect(screen.getByRole("option", { name: CARD_NETWORK_META[network].label })).toBeInTheDocument();
    }
  });

  it("'Other / Regional' is the last option (escape hatch positioning)", async () => {
    const user = userEvent.setup();
    setup();
    await user.click(screen.getByLabelText("Card network"));
    await screen.findByRole("option", { name: "Visa" });
    const options = screen.getAllByRole("option");
    expect(options[options.length - 1]).toHaveTextContent("Other / Regional");
  });
});

describe("<CardNetworkSelect> — selection", () => {
  it("calls onChange with the network value key when an option is selected", async () => {
    const user = userEvent.setup();
    const { onChange } = setup();
    await user.click(screen.getByLabelText("Card network"));
    await user.click(await screen.findByRole("option", { name: "Mastercard" }));
    expect(onChange).toHaveBeenCalledWith("mastercard");
  });

  it("calls onChange with 'rupay' when RuPay is selected", async () => {
    const user = userEvent.setup();
    const { onChange } = setup();
    await user.click(screen.getByLabelText("Card network"));
    await user.click(await screen.findByRole("option", { name: "RuPay" }));
    expect(onChange).toHaveBeenCalledWith("rupay");
  });

  it("shows the placeholder text when value is null", () => {
    setup({ value: null });
    expect(screen.getByLabelText("Card network")).toHaveTextContent("Select network…");
  });

  it("shows the selected network label when a value is set", () => {
    setup({ value: "visa" });
    expect(screen.getByLabelText("Card network")).toHaveTextContent("Visa");
  });

  it("shows the Amex label when amex is selected", () => {
    setup({ value: "amex" });
    expect(screen.getByLabelText("Card network")).toHaveTextContent("American Express");
  });
});

describe("<CardNetworkSelect> — ARIA attributes", () => {
  it("trigger has aria-required=true when required prop is set", () => {
    setup({ required: true });
    expect(screen.getByLabelText("Card network")).toHaveAttribute("aria-required", "true");
  });

  it("trigger does not have aria-required when required is omitted", () => {
    setup();
    expect(screen.getByLabelText("Card network")).not.toHaveAttribute("aria-required", "true");
  });

  it("trigger has aria-invalid=true when aria-invalid prop is set", () => {
    setup({ "aria-invalid": true });
    expect(screen.getByLabelText("Card network")).toHaveAttribute("aria-invalid", "true");
  });

  it("trigger passes aria-describedby through to the underlying element", () => {
    setup({ "aria-describedby": "hint-id error-id" });
    expect(screen.getByLabelText("Card network")).toHaveAttribute("aria-describedby", "hint-id error-id");
  });
});

describe("<CardNetworkSelect> — accessibility", () => {
  it("passes axe check in default state", async () => {
    const { container } = render(
      <>
        <label htmlFor="network">Card network</label>
        <CardNetworkSelect id="network" value={null} onChange={() => {}} />
      </>,
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it("passes axe check when a value is pre-selected", async () => {
    const { container } = render(
      <>
        <label htmlFor="network">Card network</label>
        <CardNetworkSelect id="network" value="mastercard" onChange={() => {}} />
      </>,
    );
    expect(await axe(container)).toHaveNoViolations();
  });
});
