import { render, screen } from "@testing-library/react";
import { axe } from "jest-axe";
import { describe, expect, it } from "vitest";
import { BrandWordmark } from "./brand-wordmark";

describe("<BrandWordmark>", () => {
  it("exposes exactly one accessible brand name", () => {
    render(<BrandWordmark className="h-7" />);
    expect(screen.getAllByRole("img", { name: "Spenmate" })).toHaveLength(1);
  });

  it("renders both theme variants with intrinsic dimensions and no duplicate names", () => {
    const { container } = render(<BrandWordmark className="h-7" />);
    const images = container.querySelectorAll("img");
    expect(images).toHaveLength(2);
    expect(images[0]).toHaveAttribute("src", "/images/brand/spenmate-logo-light.png");
    expect(images[1]).toHaveAttribute("src", "/images/brand/spenmate-logo-dark.png");
    for (const img of images) {
      expect(img).toHaveAttribute("width", "215");
      expect(img).toHaveAttribute("height", "53");
      expect(img).toHaveAttribute("alt", "");
    }
  });

  it("applies the caller's height class to the wrapper", () => {
    const { container } = render(<BrandWordmark className="h-6" />);
    expect(container.firstElementChild).toHaveClass("h-6");
  });

  it("has no automated accessibility violations", async () => {
    const { container } = render(<BrandWordmark className="h-7" />);
    expect(await axe(container)).toHaveNoViolations();
  });
});
