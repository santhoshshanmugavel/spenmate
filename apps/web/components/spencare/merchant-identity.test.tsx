import { render, screen } from "@testing-library/react";
import { axe } from "jest-axe";
import { describe, expect, it } from "vitest";
import { MerchantIdentity } from "./merchant-identity";

describe("MerchantIdentity", () => {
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

  it("renders category icon when categoryIconName is provided and no logoUrl", () => {
    const { container } = render(<MerchantIdentity canonicalName="Swiggy" categoryIconName="Utensils" />);
    // No initials text — icon replaces them
    expect(container.querySelector("svg")).toBeInTheDocument();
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
    const { container: a } = render(<MerchantIdentity canonicalName="Swiggy" categoryIconName="Utensils" />);
    const { container: b } = render(<MerchantIdentity canonicalName="Zomato" categoryIconName="Utensils" />);
    // Both have the same categoryIconName → same background color class
    expect(a.querySelector("span")?.className).toBe(b.querySelector("span")?.className);
  });

  it("category icon color differs for different categories", () => {
    const { container: a } = render(<MerchantIdentity canonicalName="Swiggy" categoryIconName="Utensils" />);
    const { container: b } = render(<MerchantIdentity canonicalName="Swiggy" categoryIconName="Car" />);
    // Different categoryIconName → potentially different color (hash-dependent, but Utensils ≠ Car)
    expect(a.querySelector("span")?.className).not.toBe(b.querySelector("span")?.className);
  });

  it("Store fallback color is stable for the same merchant name", () => {
    const { container: a } = render(<MerchantIdentity canonicalName="SomeMerchant" />);
    const { container: b } = render(<MerchantIdentity canonicalName="SomeMerchant" />);
    expect(a.querySelector("span")?.className).toBe(b.querySelector("span")?.className);
  });

  it("Store fallback color differs from category icon color when names hash differently", () => {
    // canonicalName and categoryIconName are different strings → colors may differ
    const { container: withCategory } = render(
      <MerchantIdentity canonicalName="SomeMerchant" categoryIconName="Utensils" />,
    );
    const { container: withoutCategory } = render(<MerchantIdentity canonicalName="SomeMerchant" />);
    // withCategory uses stableColor("Utensils"), withoutCategory uses stableColor("SomeMerchant")
    // "Utensils" and "SomeMerchant" hash to different buckets, so classes differ
    expect(withCategory.querySelector("span")?.className).not.toBe(withoutCategory.querySelector("span")?.className);
  });

  it("passes accessibility check", async () => {
    const { container } = render(<MerchantIdentity canonicalName="Swiggy" />);
    expect(await axe(container)).toHaveNoViolations();
  });
});
