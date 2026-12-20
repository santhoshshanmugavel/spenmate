import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AddAccountSheet } from "./add-account-sheet.js";

describe("<AddAccountSheet> credit card configuration choice", () => {
  it("offers individual vs shared and swaps the form", async () => {
    const user = userEvent.setup();
    render(<AddAccountSheet open onOpenChange={() => {}} onCreated={() => {}} />);

    await user.click(screen.getByRole("tab", { name: "Credit card" }));

    const individual = screen.getByRole("radio", { name: /Individual credit card/ });
    const shared = screen.getByRole("radio", { name: /Shared credit facility/ });
    expect(individual).toHaveAttribute("aria-checked", "true");

    await user.click(shared);
    expect(shared).toHaveAttribute("aria-checked", "true");
    expect(screen.getByLabelText("Facility name")).toBeInTheDocument();

    await user.click(individual);
    expect(screen.getByRole("button", { name: "Add card" })).toBeInTheDocument();
  });
});
