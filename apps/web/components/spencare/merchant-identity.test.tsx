import { render, screen } from "@testing-library/react";
import { axe } from "jest-axe";
import { describe, expect, it } from "vitest";
import { MerchantIdentity } from "./merchant-identity";

describe("MerchantIdentity", () => {
  it("renders initials from canonical name", () => {
    render(<MerchantIdentity canonicalName="Swiggy" />);
    expect(screen.getByText("S")).toBeInTheDocument();
  });

  it("renders nothing when canonicalName is null", () => {
    const { container } = render(<MerchantIdentity canonicalName={null} />);
    expect(container.firstChild).toBeNull();
  });

  it("renders nothing when canonicalName is undefined", () => {
    const { container } = render(<MerchantIdentity />);
    expect(container.firstChild).toBeNull();
  });

  it("uses uppercase first letter as initials", () => {
    render(<MerchantIdentity canonicalName="amazon" />);
    expect(screen.getByText("A")).toBeInTheDocument();
  });

  it("renders an img element when logoUrl is provided", () => {
    render(<MerchantIdentity canonicalName="Netflix" logoUrl="https://example.com/logo.png" />);
    const img = screen.getByRole("img");
    expect(img).toHaveAttribute("src", "https://example.com/logo.png");
    expect(img).toHaveAttribute("alt", "Netflix");
  });

  it("produces consistent initials for the same name", () => {
    const { rerender } = render(<MerchantIdentity canonicalName="Uber" />);
    expect(screen.getByText("U")).toBeInTheDocument();
    rerender(<MerchantIdentity canonicalName="Uber" />);
    expect(screen.getByText("U")).toBeInTheDocument();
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

  it("falls back to initials when categoryIconName is unrecognised", () => {
    render(<MerchantIdentity canonicalName="Swiggy" categoryIconName="NotARealIcon" />);
    expect(screen.getByText("S")).toBeInTheDocument();
  });

  it("passes accessibility check", async () => {
    const { container } = render(<MerchantIdentity canonicalName="Swiggy" />);
    expect(await axe(container)).toHaveNoViolations();
  });
});
