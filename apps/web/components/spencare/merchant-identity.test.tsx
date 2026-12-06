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

  it("passes accessibility check", async () => {
    const { container } = render(<MerchantIdentity canonicalName="Swiggy" />);
    expect(await axe(container)).toHaveNoViolations();
  });
});
