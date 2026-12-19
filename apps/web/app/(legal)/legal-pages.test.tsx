import { render, screen, within } from "@testing-library/react";
import { axe } from "jest-axe";
import { describe, expect, it } from "vitest";
import LegalLayout from "./layout";
import PrivacyPage from "./privacy/page";
import TermsPage from "./terms/page";

const PAGES = [
  ["Privacy Policy", PrivacyPage],
  ["Terms of Service", TermsPage],
] as const;

function renderPage(Page: () => React.ReactElement) {
  return render(
    <LegalLayout>
      <Page />
    </LegalLayout>,
  );
}

describe.each(PAGES)("%s page", (heading, Page) => {
  it("has no automated accessibility violations", async () => {
    const { container } = renderPage(Page);
    expect(await axe(container)).toHaveNoViolations();
  });

  it("exposes a single main landmark containing the one h1", () => {
    renderPage(Page);
    const main = screen.getByRole("main");
    expect(screen.getAllByRole("main")).toHaveLength(1);
    expect(within(main).getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(within(main).getByRole("heading", { level: 1, name: heading })).toBeInTheDocument();
  });

  it("offers clear home and sign-in navigation with a decorative arrow hidden from assistive tech", () => {
    renderPage(Page);
    expect(screen.getByRole("link", { name: "Spenmate home" })).toHaveAttribute("href", "/");
    const signIn = screen.getByRole("link", { name: "Back to sign in" });
    expect(signIn).toHaveAttribute("href", "/login");
    expect(signIn.querySelector('[aria-hidden="true"]')?.textContent).toBe("←");
  });

  it("links the canonical legal URLs from a labelled Legal navigation", () => {
    renderPage(Page);
    const nav = screen.getByRole("navigation", { name: "Legal" });
    expect(within(nav).getByRole("link", { name: "Privacy Policy" })).toHaveAttribute("href", "/privacy");
    expect(within(nav).getByRole("link", { name: "Terms of Service" })).toHaveAttribute("href", "/terms");
  });

  it("no longer uses Spencare as a product name or references the retired Android app / old bot", () => {
    const { container } = renderPage(Page);
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/Android/i);
    expect(text).not.toMatch(/@Spencare_bot/i);
    // The only remaining "spencare" token is the unconfirmed legacy contact address.
    const withoutContact = text.replaceAll("hello@spencare.app", "");
    expect(withoutContact).not.toMatch(/spencare/i);
    expect(text).toContain("Spenmate");
  });

  it("retains the unconfirmed legacy contact address in exactly one flagged place (owner review)", () => {
    const { container } = renderPage(Page);
    expect((container.textContent ?? "").split("hello@spencare.app").length - 1).toBe(1);
  });
});

describe("legal page content integrity", () => {
  it("terms sections are numbered contiguously 1..14 after removing the retired Android section", () => {
    renderPage(TermsPage);
    const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent ?? "");
    headings.forEach((text, index) => expect(text.startsWith(`${index + 1}. `)).toBe(true));
    expect(headings).toHaveLength(14);
    expect(headings.at(-1)).toBe("14. Contact");
  });

  it("cross-references to the Contact section point at real section numbers", () => {
    const privacy = renderPage(PrivacyPage).container.textContent ?? "";
    expect(privacy).toContain("Section 10 (Contact)");
    expect(screen.getByRole("heading", { level: 2, name: "10. Contact" })).toBeInTheDocument();
  });

  it("terms cross-references to the Contact section point at the real heading", () => {
    const terms = renderPage(TermsPage).container.textContent ?? "";
    expect(terms).toContain("Section 14 (Contact)");
    expect((terms.match(/Section 14 \(Contact\)/g) ?? []).length).toBe(2);
    expect(screen.getByRole("heading", { level: 2, name: "14. Contact" })).toBeInTheDocument();
  });

  it("does not claim the Gmail integration currently works or can be connected", () => {
    const privacy = renderPage(PrivacyPage).container.textContent ?? "";
    expect(privacy).toMatch(/Gmail integration was\s+retired/i);
    expect(privacy).toMatch(/no longer connect to or scan Gmail/i);
  });
});
