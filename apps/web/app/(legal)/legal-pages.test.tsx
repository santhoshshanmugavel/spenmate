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
    expect(text).not.toMatch(/spencare/i);
    expect(text).toContain("Spenmate");
  });

  it("shows the confirmed support contact address in exactly one place", () => {
    const { container } = renderPage(Page);
    expect((container.textContent ?? "").split("santhosh@spenmate.com").length - 1).toBe(1);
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
    expect(privacy).toContain("Section 12 (Contact)");
    expect(screen.getByRole("heading", { level: 2, name: "12. Contact" })).toBeInTheDocument();
  });

  it("terms cross-references to the Contact section point at the real heading", () => {
    const terms = renderPage(TermsPage).container.textContent ?? "";
    expect(terms).toContain("Section 14 (Contact)");
    expect((terms.match(/Section 14 \(Contact\)/g) ?? []).length).toBe(2);
    expect(screen.getByRole("heading", { level: 2, name: "14. Contact" })).toBeInTheDocument();
  });

  it("describes an active, optional Gmail integration with Limited Use compliance", () => {
    const privacy = renderPage(PrivacyPage).container.textContent ?? "";
    // Integration is active and optional
    expect(privacy).toMatch(/gmail.*integration.*optional/i);
    // Read-only scope
    expect(privacy).toContain("gmail.readonly");
    // Raw email body is not retained — schema-enforced locked decision
    expect(privacy).toMatch(/raw email body|raw attachment content.*not retained|not stored/i);
    // Google API Services User Data Policy compliance statement required by Google
    expect(privacy).toContain("Google API Services User Data Policy");
    // Limited Use requirement — required by Google for restricted scopes
    expect(privacy).toMatch(/Limited Use/);
    // Revocation is best-effort — accuracy requirement from implementation
    expect(privacy).toMatch(/best.effort/i);
  });

  it("reconciles Limited Use with the AI data flow: derived data coverage, phase accuracy and consent", () => {
    const privacy = renderPage(PrivacyPage).container.textContent ?? "";
    // Limited Use covers derived data, not just raw Gmail data
    expect(privacy).toMatch(/data derived from it|data derived from.*gmail/i);
    // Both uses explicitly listed: (a) Gmail review and (b) Spensa AI
    expect(privacy).toMatch(/Spensa.*financial.*assist|Spensa AI.*financial/i);
    // "Solely" for Gmail review is gone — both uses covered
    expect(privacy).not.toMatch(/used solely.*gmail.*review|solely.*gmail/i);
    // Transfer of derived data to AI providers is disclosed as explicitly disclosed use
    expect(privacy).toMatch(/explicitly disclosed.*use|explicitly disclosed/i);
    // Spensa AI use of Gmail-derived data is conditional on email sync being active
    expect(privacy).toMatch(/when email sync is active.*Spensa|when.*sync.*active.*spensa/i);
    // Consent is established when both Gmail and Spensa are in use — not from BYOK alone
    expect(privacy).toMatch(/simultaneous.*use.*Gmail.*Spensa|use.*Gmail.*Spensa.*consent|when.*sync.*active.*consent/i);
    // Current phase disclosure: email sync is not yet active
    expect(privacy).toMatch(/email sync is not yet active|sync.*not yet active/i);
    // Section 5 AI providers entry cross-references Section 3 for Gmail-derived context
    expect(privacy).toMatch(/Section 3/i);
    // Raw email content still never reaches AI
    expect(privacy).toMatch(/not.*raw email content|never.*raw email content/i);
  });

  it("accurately describes the Gmail disconnect lifecycle", () => {
    const privacy = renderPage(PrivacyPage).container.textContent ?? "";
    // Three-step disconnect: revoke at Google + clear credentials + purge candidates
    expect(privacy).toMatch(/revoc|revoke/i);
    expect(privacy).toMatch(/credential.*cleared|cleared.*credential|token.*cleared|cleared.*token/i);
    expect(privacy).toMatch(/pending.*candidate|unreviewed.*candidate/i);
    // Confirmed transactions are NOT deleted on disconnect
    expect(privacy).toMatch(/already confirmed.*remain|confirmed.*remain/i);
  });

  it("distinguishes current Phase 1A connection capability from future email sync", () => {
    const privacy = renderPage(PrivacyPage).container.textContent ?? "";
    // Current state: connection established, no message reading yet
    expect(privacy).toMatch(/no Gmail messages are read|messages are read at this stage/i);
    // Future sync framed conditionally
    expect(privacy).toMatch(/when.*email sync.*active|when.*sync.*active/i);
    // AI clause: confirmed transactions, not "explicitly ask about Gmail-detected"
    expect(privacy).toMatch(/confirmed.*transaction.*financial.*data|confirmed.*gmail.*transaction/i);
    // Raw email never reaches AI
    expect(privacy).toMatch(/not.*raw email content|never.*raw email content/i);
  });
});
