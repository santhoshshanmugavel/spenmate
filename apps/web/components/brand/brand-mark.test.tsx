import { render, screen } from "@testing-library/react";
import { axe } from "jest-axe";
import { describe, expect, it } from "vitest";
import { BrandMark } from "./brand-mark";

describe("<BrandMark>", () => {
  it("announces the product name and uses the shared landing-page asset by default", () => {
    render(<BrandMark />);
    const mark = screen.getByRole("img", { name: "Spenmate" });
    expect(mark).toHaveAttribute("src", "/images/brand/spenmate-icon.svg");
    expect(mark).toHaveAttribute("width", "24");
    expect(mark).toHaveAttribute("height", "24");
  });

  it("is hidden from assistive technology when decorative", () => {
    render(<BrandMark decorative />);
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });

  it("honors a custom rendered size", () => {
    render(<BrandMark size={24} />);
    expect(screen.getByRole("img", { name: "Spenmate" })).toHaveAttribute("width", "24");
  });

  it("has no automated accessibility violations", async () => {
    const { container } = render(<BrandMark />);
    expect(await axe(container)).toHaveNoViolations();
  });
});
