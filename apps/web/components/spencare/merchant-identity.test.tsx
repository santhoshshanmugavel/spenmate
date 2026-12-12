import { fireEvent, render, screen } from "@testing-library/react";
import { axe } from "jest-axe";
import { describe, expect, it } from "vitest";
import { MerchantIdentity } from "./merchant-identity";

describe("MerchantIdentity", () => {
  it("renders the correct Instamart logo with preserved proportions", () => {
    render(<MerchantIdentity canonicalName="Instamart" logoUrl="https://official.example/instamart.png" />);
    expect(screen.getByRole("img", { name: "Instamart" })).toHaveClass("object-contain");
    expect(screen.getByRole("img")).toHaveAttribute("src", "https://official.example/instamart.png");
  });

  it("falls back on an image failure but retries a refreshed URL", () => {
    const { rerender } = render(<MerchantIdentity canonicalName="Instamart" logoUrl="https://official.example/expired.png" />);
    fireEvent.error(screen.getByRole("img"));
    expect(screen.queryByRole("img")).toBeNull();
    rerender(<MerchantIdentity canonicalName="Instamart" logoUrl="https://official.example/refreshed.png" />);
    expect(screen.getByRole("img")).toHaveAttribute("src", "https://official.example/refreshed.png");
  });
  it("renders a Store icon fallback for a canonical name without logo or category icon", () => {
    const { container } = render(<MerchantIdentity canonicalName="Swiggy" />);
    expect(container.querySelector("svg")).toBeInTheDocument();
    expect(container.querySelector("span")).toBeInTheDocument();
  });

  it("renders nothing when canonicalName is null", () => {
    const { container } = render(<MerchantIdentity canonicalName={null} />);
    expect(container.firstChild).toBeNull();
  });

  it("renders nothing when canonicalName is undefined", () => {
    const { container } = render(<MerchantIdentity />);
    expect(container.firstChild).toBeNull();
  });

  it("renders a Store icon fallback regardless of canonicalName casing", () => {
    const { container } = render(<MerchantIdentity canonicalName="amazon" />);
    expect(container.querySelector("svg")).toBeInTheDocument();
  });

  it("renders an img element when logoUrl is provided", () => {
    render(<MerchantIdentity canonicalName="Netflix" logoUrl="https://example.com/logo.png" />);
    const img = screen.getByRole("img");
    expect(img).toHaveAttribute("src", "https://example.com/logo.png");
    expect(img).toHaveAttribute("alt", "Netflix");
  });

  it("renders Store icon consistently for the same name", () => {
    const { container, rerender } = render(<MerchantIdentity canonicalName="Uber" />);
    const firstClass = container.querySelector("span")?.className;
    rerender(<MerchantIdentity canonicalName="Uber" />);
    expect(container.querySelector("span")?.className).toBe(firstClass);
  });

  it("uses the merchant fallback rather than a category-dependent icon when no logo exists", () => {
    const { container } = render(<MerchantIdentity canonicalName="Swiggy" categoryIconName="Utensils" />);
    // No initials text — icon replaces them
    expect(container.querySelector("svg")).toBeInTheDocument();
    expect(container.querySelector("svg")?.getAttribute("class")).toContain("lucide-store");
    expect(container.querySelector("span")).not.toHaveTextContent("S");
  });

  it("renders logo over category icon when both are provided", () => {
    render(<MerchantIdentity canonicalName="Swiggy" logoUrl="https://example.com/logo.png" categoryIconName="Utensils" />);
    expect(screen.getByRole("img")).toHaveAttribute("src", "https://example.com/logo.png");
  });

  it("falls back to Store icon when categoryIconName is unrecognised", () => {
    const { container } = render(<MerchantIdentity canonicalName="Swiggy" categoryIconName="NotARealIcon" />);
    expect(container.querySelector("svg")).toBeInTheDocument();
  });

  it("category icon color is stable across the same category regardless of merchant name", () => {
    const { container: a } = render(<MerchantIdentity categoryIconName="Utensils" />);
    const { container: b } = render(<MerchantIdentity categoryIconName="Utensils" />);
    // Both have the same categoryIconName → same background color class
    expect(a.querySelector("span")?.className).toBe(b.querySelector("span")?.className);
  });

  it("category icon color differs for different categories", () => {
    const { container: a } = render(<MerchantIdentity categoryIconName="Utensils" />);
    const { container: b } = render(<MerchantIdentity categoryIconName="Car" />);
    // Different categoryIconName → potentially different color (hash-dependent, but Utensils ≠ Car)
    expect(a.querySelector("span")?.className).not.toBe(b.querySelector("span")?.className);
  });

  it("Store fallback color is stable for the same merchant name", () => {
    const { container: a } = render(<MerchantIdentity canonicalName="SomeMerchant" />);
    const { container: b } = render(<MerchantIdentity canonicalName="SomeMerchant" />);
    expect(a.querySelector("span")?.className).toBe(b.querySelector("span")?.className);
  });

  it("merchant fallback stays identical across categories and capitalization", () => {
    const { container: withCategory } = render(
      <MerchantIdentity canonicalName="SomeMerchant" categoryIconName="Utensils" />,
    );
    const { container: withoutCategory } = render(<MerchantIdentity canonicalName="  SOMEMERCHANT  " categoryIconName="Car" />);
    expect(withCategory.querySelector("span")?.className).toBe(withoutCategory.querySelector("span")?.className);
    expect(withCategory.querySelector("svg")?.getAttribute("class")).toContain("lucide-store");
  });

  it("passes accessibility check", async () => {
    const { container } = render(<MerchantIdentity canonicalName="Swiggy" />);
    expect(await axe(container)).toHaveNoViolations();
  });
});
