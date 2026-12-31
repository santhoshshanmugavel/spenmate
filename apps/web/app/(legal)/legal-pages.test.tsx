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

  it("describes an optional Gmail connection with Limited Use compliance and read-only scopes", () => {
    const privacy = renderPage(PrivacyPage).container.textContent ?? "";
    expect(privacy).toMatch(/gmail.*integration.*optional/i);
    // Every requested scope is disclosed in context
    expect(privacy).toContain("gmail.readonly");
    expect(privacy).toMatch(/openid.*email scopes|email.*scopes/i);
    // Google API Services User Data Policy compliance statement required by Google
    expect(privacy).toContain("Google API Services User Data Policy");
    expect(privacy).toMatch(/Limited Use/);
    // Revocation is best-effort — accuracy requirement from implementation
    expect(privacy).toMatch(/best.effort/i);
    // Limited Use restrictions are explicit
    expect(privacy).toMatch(/no advertising|do not use Google user data.*advertis/i);
    expect(privacy).toMatch(/no sale|do not sell Google user data/i);
    expect(privacy).toMatch(/train generalized AI|generalized AI or machine-learning/i);
  });

  it("describes the shipped Gmail-derived AI consent model accurately", () => {
    const privacy = renderPage(PrivacyPage).container.textContent ?? "";
    // The previous implied-consent model must be gone
    expect(privacy).not.toMatch(/simultaneous.*use.*consent|establishes your consent/i);
    // A separate, explicit consent governs aggregate Gmail-derived context
    expect(privacy).toMatch(/separate,\s*explicit consent/i);
    expect(privacy).toMatch(/is not consent/i);
    expect(privacy).toMatch(/aggregate financial figures that may reflect Gmail-imported transactions/i);
    // Individual Gmail-derived records remain excluded
    expect(privacy).toMatch(/Individual Gmail-derived\s+transaction records remain excluded/i);
    // Revocation semantics are stated honestly
    expect(privacy).toMatch(/revoke consent at any\s+time/i);
    expect(privacy).toMatch(/does not delete existing Spensa conversation history/i);
    // Gmail message content never reaches an AI provider
    expect(privacy).toMatch(/Gmail message content[\s\S]{0,140}never sent to an AI provider/i);
    // The retired "Spensa is unavailable / future opt-in" wording is gone
    expect(privacy).not.toMatch(/Spensa is unavailable/i);
    expect(privacy).not.toMatch(/Gmail-derived transaction records are excluded from Spensa/i);
    expect(privacy).not.toMatch(/We will update this policy and obtain your separate/i);
  });

  it("separates the current connection phase from future email sync and attachment behavior", () => {
    const privacy = renderPage(PrivacyPage).container.textContent ?? "";
    // Current state: connection only, no message content read
    expect(privacy).toMatch(/email sync is not enabled in this release/i);
    expect(privacy).toMatch(/does not read (the content of your )?Gmail message/i);
    // Future sync framed conditionally
    expect(privacy).toMatch(/when email sync is active|when the email sync feature is enabled/i);
    // Attachments are not claimed as processed
    expect(privacy).toMatch(/attachments are not read or stored|do not read or process email attachments/i);
    expect(privacy).not.toMatch(/pdf attachment.*extract/i);
  });

  it("describes storage, retention, disconnect and account deletion accurately", () => {
    const privacy = renderPage(PrivacyPage).container.textContent ?? "";
    // Stored provenance matches the candidate repository
    expect(privacy).toMatch(/sender domain \(not the full sender address\)/i);
    expect(privacy).toMatch(/amount,\s*currency,\s*merchant name,\s*transaction date,\s*event type/i);
    expect(privacy).toMatch(/payment reference identifiers/i);
    expect(privacy).toMatch(/last four digits of the payment instrument/i);
    expect(privacy).toMatch(/account balance\s*or available-credit snapshot/i);
    expect(privacy).toMatch(/extraction\s*confidence and diagnostics/i);
    // Rejected candidates are retained, not deleted
    expect(privacy).toMatch(/rejected candidates are retained for audit/i);
    // Pending candidates are purged on disconnect
    expect(privacy).toMatch(/pending, unreviewed Gmail candidates are deleted/i);
    // Connection row survives disconnect
    expect(privacy).toMatch(/gmail connection record.*retained for audit/i);
    // Raw email content is never retained
    expect(privacy).toMatch(/raw email bod/i);
    // Account deletion covers Gmail records
    expect(privacy).toMatch(/including your Gmail connection record, Gmail candidates/i);
  });

  it("accurately describes the Gmail disconnect lifecycle", () => {
    const privacy = renderPage(PrivacyPage).container.textContent ?? "";
    // Disconnect: revoke at Google + clear credentials + purge candidates
    expect(privacy).toMatch(/revoc|revoke/i);
    expect(privacy).toMatch(/credential.*cleared|cleared.*credential|token.*cleared|cleared.*token/i);
    expect(privacy).toMatch(/pending.*candidate|unreviewed.*candidate/i);
    // Confirmed transactions are NOT deleted on disconnect
    expect(privacy).toMatch(/already confirmed.*remain|confirmed.*remain/i);
  });

  it("states honestly what the JSON export does not include", () => {
    const privacy = renderPage(PrivacyPage).container.textContent ?? "";
    expect(privacy).toMatch(
      /Gmail connection data and Gmail candidates are not included in that export/i,
    );
  });

  it("carries Google's required use-and-transfer disclosure and the at-rest encryption disclosure", () => {
    const privacy = renderPage(PrivacyPage).container.textContent ?? "";
    expect(privacy).toMatch(
      /use and transfer to any other app of information received from Google APIs/i,
    );
    expect(privacy).toMatch(/AES-256-GCM/);
  });

  it("terms describe the optional Gmail connection, best-effort revocation and audit retention", () => {
    const terms = renderPage(TermsPage).container.textContent ?? "";
    expect(terms).toContain("gmail.readonly");
    expect(terms).toMatch(/connection phase/i);
    expect(terms).toMatch(/email sync is not enabled/i);
    expect(terms).toMatch(/best.effort/i);
    expect(terms).toMatch(/Rejected\s*candidates are retained for audit/i);
  });
});
