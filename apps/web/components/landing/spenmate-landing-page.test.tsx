import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "jest-axe";
import { landingContent, type LandingContentConfig } from "@/lib/landing-content";

vi.mock("next/font/google", () => ({
  Instrument_Sans: () => ({ variable: "--font-landing-sans" }),
}));

import { SpenmateLandingPage } from "./spenmate-landing-page";

describe("SpenmateLandingPage", () => {
  // The landing page has several setInterval-driven carousels (vehicles 4.5s, activity 4.5s,
  // etc.). Under CPU pressure in the full suite, these intervals fire before the test reaches
  // assertions that depend on the initial carousel state, causing non-deterministic failures
  // (wrong vehicle image, wrong activity row, etc.). Faking only setInterval/clearInterval
  // pins carousel state to t=0 for the entire test, while leaving setTimeout real so that
  // userEvent's internal async event dispatch continues to work without timeouts.
  beforeEach(() => vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] }));
  afterEach(() => vi.useRealTimers());

  it("renders minimal header, reference-matched Safe-to-Spend hero, single-row feature tabs without mid-page signup clutter, and clean auth/legal links", () => {
    const { container } = render(<SpenmateLandingPage content={landingContent} />);

    const text = container.textContent ?? "";
    expect(text).toContain("Spenmate");
    expect(text).toContain("Spensa");
    expect(text).not.toMatch(/\bspencare\b/i);
    expect(text).not.toContain("—");
    expect(text).not.toContain("gmail.readonly");

    // Minimal header: logo, Login, Create your account only
    const header = container.querySelector("header")!;
    expect(within(header).queryByRole("navigation")).not.toBeInTheDocument();
    expect(within(header).getByRole("link", { name: "Spenmate" })).toHaveAttribute("href", "#top");
    expect(within(header).getByRole("link", { name: "Login" })).toHaveAttribute("href", "/login");
    expect(within(header).getByRole("link", { name: "Create your account" })).toHaveAttribute(
      "href",
      "/signup",
    );

    // Hero Safe-to-Spend panel matching design details
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Know what’s safe to spend after your plans.",
      }),
    ).toBeInTheDocument();
    expect(screen.getByText("Bank ₹78,500")).toBeInTheDocument();
    expect(screen.getByText("Cash ₹4,500")).toBeInTheDocument();
    expect(screen.getByText("₹30,000")).toBeInTheDocument();
    expect(screen.getByText(/₹83,000 owned cash − ₹53,000 planned/)).toBeInTheDocument();
    expect(screen.getByText("Separate from cash")).toBeInTheDocument();
    expect(screen.getByText("Credit card limit ₹60,000")).toBeInTheDocument();
    expect(screen.getByText("Investments ₹1,92,000")).toBeInTheDocument();
    expect(text).not.toMatch(/salary deposit/i);
    expect(text).not.toContain("85,000");
    expect(text).not.toContain("HDFC Millennia");

    // Story sections do NOT repeat Create your account / Login links mid-page
    for (const section of landingContent.storySections) {
      const el = container.querySelector(`#${section.id}`) as HTMLElement;
      expect(within(el).queryByRole("link", { name: /Create your account/i })).toBeNull();
      expect(within(el).queryByRole("link", { name: "Login" })).toBeNull();
    }

    // Verified official SVG/PNG marks across sections (Netflix, Swiggy, Airtel, HDFC Bank, IDFC FIRST Bank)
    for (const mark of screen.getAllByRole("img", { name: "Netflix mark" })) {
      expect(mark).toHaveAttribute("src", "/images/merchants/netflix.svg");
    }
    expect(screen.getByRole("img", { name: "Swiggy mark" })).toHaveAttribute(
      "src",
      "/images/merchants/swiggy.svg",
    );
    expect(screen.getByRole("img", { name: "Airtel mark" })).toHaveAttribute(
      "src",
      "/images/merchants/airtel.svg",
    );
    expect(screen.getAllByRole("img", { name: "HDFC Bank mark" }).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole("img", { name: "IDFC FIRST Bank mark" })).toHaveAttribute(
      "src",
      "/images/merchants/idfc-bank.png",
    );

    // Auth links in Header, Hero, Closing CTA only (none in Footer); legal links in Footer
    expect(screen.getAllByRole("link", { name: /Create your account/i })).toHaveLength(3);
    expect(screen.getAllByRole("link", { name: "Login" })).toHaveLength(3);
    const footer = container.querySelector("footer")!;
    expect(within(footer).queryByRole("link", { name: /Create your account/i })).toBeNull();
    expect(within(footer).queryByRole("link", { name: "Login" })).toBeNull();
    expect(within(footer).queryByText(/Account/i)).toBeNull();
    expect(within(footer).queryByText(/illustrative/i)).toBeNull();
    expect(within(footer).getByText("© 2026 Spenmate.")).toBeInTheDocument();
    expect(within(footer).getByText("Vibecoded by Santhosh Shanmugavel")).toBeInTheDocument();
    expect(within(footer).getByRole("link", { name: "santhoshdesign.com" })).toHaveAttribute(
      "href",
      "https://santhoshdesign.com",
    );
    expect(within(footer).getByRole("link", { name: "hello@santhoshdesign.com" })).toHaveAttribute(
      "href",
      "mailto:hello@santhoshdesign.com",
    );
    expect(within(footer).getByRole("link", { name: /LinkedIn/i })).toHaveAttribute(
      "href",
      "https://www.linkedin.com/in/santhoshdesign/",
    );
    expect(within(footer).getByRole("img", { name: "LinkedIn icon" })).toHaveAttribute(
      "src",
      "/images/brand/linkedin.svg",
    );
    expect(screen.getByRole("link", { name: "Privacy Policy" })).toHaveAttribute(
      "href",
      "/privacy",
    );
    expect(screen.getByRole("link", { name: "Terms of Service" })).toHaveAttribute("href", "/terms");
  });

  it("enforces strict copy and product boundaries across all content", () => {
    const serialized = JSON.stringify(landingContent);
    expect(serialized).not.toContain("—");
    expect(serialized).not.toMatch(/spencare/i);
    expect(serialized).not.toMatch(/spenza/i);
    expect(serialized).not.toMatch(/epfo|uan|provident/i);
    expect(serialized).not.toMatch(/gmail\.readonly|bank-login syncing|auto-post|notification listener/i);
    expect(serialized).not.toMatch(
      /bank-level security|end-to-end encrypted|top secret|plaid|subscription cancellation|bill negotiation|credit score|App Store|Google Play|Play Store app|million users|guaranteed savings|offline mode|background sync|openrouter/i,
    );
    expect(serialized).not.toMatch(/salary deposit/i);
    expect(serialized).not.toContain("85,000");
    expect(serialized).not.toContain("85000");
    expect(serialized).not.toContain("HDFC Millennia");
    for (const rowSet of landingContent.hero.scene.rotatingSets) {
      expect(rowSet).toHaveLength(5);
      const uniqueLabels = new Set(rowSet.map((r) => r.label.toLowerCase()));
      expect(uniqueLabels.size).toBe(5);
    }
  });

  it("supports interactive Hero check, Statement/Receipt/Gmail tabs (without Duplicate), multi-budget view, Smart Save round-up (987->1000 save 13), Spensa Confirm, Privacy Mode, MCP scope, and FAQ", async () => {
    const user = userEvent.setup();
    render(<SpenmateLandingPage content={landingContent} />);

    // Hero switch (₹30,000 -> ₹26,000) & dynamic 5-row rotation
    const dynamicHeroBtn = screen.getByRole("button", {
      name: /Cycle through planned commitments and spend scenarios/i,
    });
    expect(within(dynamicHeroBtn).getByText("House rent")).toBeInTheDocument();
    await user.click(dynamicHeroBtn);
    expect(within(dynamicHeroBtn).getByText("Shared flat rent")).toBeInTheDocument();
    expect(within(dynamicHeroBtn).getByText("Term life insurance")).toBeInTheDocument();
    expect(within(dynamicHeroBtn).getByText("Swiggy dinner")).toBeInTheDocument();
    expect(within(dynamicHeroBtn).getByText("IDFC FIRST Wealth")).toBeInTheDocument();
    expect(within(dynamicHeroBtn).getByText("Digital Gold reserve")).toBeInTheDocument();

    const heroSwitch = screen.getByRole("switch", {
      name: /Check a ₹4,000 dinner plan/i,
    });
    expect(heroSwitch).toBeInTheDocument();
    await user.click(heroSwitch);
    expect(screen.getByText(/₹83,000 owned cash − ₹57,000 planned/)).toBeInTheDocument();

    // Keep Current: All activity 4 rotating sets -> Statement (Analyzing -> Adding -> Completed) -> Receipt -> Gmail alerts
    expect(screen.getByText("Client retainer credit")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show activity set 2 of 4" }));
    expect(screen.getByText("Blinkit")).toBeInTheDocument();
    expect(screen.getByText("Flipkart")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show activity set 3 of 4" }));
    expect(screen.getByText("Flight refund credit")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show activity set 4 of 4" }));
    expect(screen.getByText("Quarterly dividend")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show activity set 1 of 4" }));

    const statementTab = screen.getByRole("tab", { name: "Statement import" });
    await user.click(statementTab);
    const statementPanel = document.getElementById(
      statementTab.getAttribute("aria-controls")!,
    )!;
    expect(within(statementPanel).getByText(/1\. Upload CSV or PDF/)).toBeInTheDocument();
    expect(
      within(statementPanel).getByText("Spensa is analyzing your statement..."),
    ).toBeInTheDocument();
    await user.click(within(statementPanel).getByRole("button", { name: "Adding" }));
    expect(
      within(statementPanel).getByText("Adding as transactions to HDFC Bank..."),
    ).toBeInTheDocument();
    await user.click(within(statementPanel).getByRole("button", { name: "Completed" }));
    expect(within(statementPanel).getByText("Bank statement import completed")).toBeInTheDocument();
    expect(within(statementPanel).getByRole("img", { name: "Zomato mark" })).toHaveAttribute(
      "src",
      "/images/merchants/zomato.svg",
    );
    expect(within(statementPanel).getByRole("img", { name: "Amazon mark" })).toHaveAttribute(
      "src",
      "/images/merchants/amazon.svg",
    );
    expect(within(statementPanel).getByRole("img", { name: "Uber mark" })).toHaveAttribute(
      "src",
      "/images/merchants/uber.svg",
    );

    await user.click(screen.getByRole("tab", { name: "Receipt review" }));
    expect(screen.getByText("Log this coffee receipt from my Cash wallet.")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Claude logo" })).toHaveAttribute(
      "src",
      "/images/providers/claude.svg",
    );
    expect(screen.getByRole("img", { name: "ChatGPT logo" })).toHaveAttribute(
      "src",
      "/images/providers/chatgpt.svg",
    );
    expect(screen.getByRole("img", { name: "Gemini logo" })).toHaveAttribute(
      "src",
      "/images/providers/gemini.svg",
    );
    await user.click(screen.getByRole("button", { name: "Zepto invoice" }));
    expect(screen.getByText("Captured line items (3)")).toBeInTheDocument();
    expect(screen.getByText("Organic Milk (1L)")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cafe receipt" }));
    await user.click(screen.getByRole("button", { name: "Confirm receipt" }));
    expect(screen.getByText("Saved to Cash wallet")).toBeInTheDocument();

    const gmailTab = screen.getByRole("tab", { name: "Gmail alerts" });
    await user.click(gmailTab);
    const gmailPanel = document.getElementById(gmailTab.getAttribute("aria-controls")!)!;
    expect(within(gmailPanel).getByRole("img", { name: "Gmail icon" })).toHaveAttribute(
      "src",
      "/images/providers/gmail.svg",
    );
    expect(within(gmailPanel).getByText("Coming soon")).toBeInTheDocument();
    expect(within(gmailPanel).queryByText("Syncing live")).not.toBeInTheDocument();
    expect(within(gmailPanel).getByText(/soon staged for review/i)).toBeInTheDocument();
    expect(within(gmailPanel).getByText(/Illustrative preview/i)).toBeInTheDocument();
    expect(within(gmailPanel).getByText(/When email sync launches/i)).toBeInTheDocument();
    expect(within(gmailPanel).getByText("Swiggy")).toBeInTheDocument();
    expect(within(gmailPanel).getByText("Uber")).toBeInTheDocument();
    expect(within(gmailPanel).getByText("Airtel")).toBeInTheDocument();
    expect(within(gmailPanel).getByText("Spotify")).toBeInTheDocument();
    expect(within(gmailPanel).queryByRole("button", { name: "Duplicate" })).not.toBeInTheDocument();
    expect(within(gmailPanel).getAllByRole("button", { name: "Accept" })).toHaveLength(4);
    expect(within(gmailPanel).getAllByRole("button", { name: "Edit" })).toHaveLength(4);
    expect(within(gmailPanel).getAllByRole("button", { name: "Reject" })).toHaveLength(4);
    await user.click(within(gmailPanel).getAllByRole("button", { name: "Accept" })[0]!);
    expect(within(gmailPanel).getByText(/Accepted \(demo\) · Reset/i)).toBeInTheDocument();

    // Plan upcoming payments: 16 rotating examples mixing One time, Monthly, Quarterly, Half-yearly, Yearly & reserve progress
    expect(screen.getByText("Showing 1–4 of 16 examples")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "House rent" })).toBeInTheDocument();
    expect(screen.getByText("Quarterly · Saving ₹2,500 / mo")).toBeInTheDocument();
    expect(screen.getByText("₹5,000 of ₹7,500 reserved")).toBeInTheDocument();
    expect(screen.getByText("Yearly · Saving ₹1,500 / mo")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show upcoming examples set 2 of 4" }));
    expect(screen.getByRole("heading", { name: "Airtel Black" })).toBeInTheDocument();
    expect(screen.getByText("Half-yearly · Saving ₹3,000 / mo")).toBeInTheDocument();
    expect(screen.getByText("One time · Saving ₹2,500 / mo")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show upcoming examples set 4 of 4" }));
    expect(screen.getByRole("heading", { name: "Amazon Prime" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "iCloud+ 200GB" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show upcoming examples set 1 of 4" }));

    // Budgets: Separate single categories, scannable left/spent hierarchy, & 3 rotating category sets
    const budgetsTab = screen.getByRole("tab", { name: "Budgets" });
    const budgetsPanel = document.getElementById(
      budgetsTab.getAttribute("aria-controls")!,
    )!;
    expect(within(budgetsPanel).getByText("Groceries")).toBeInTheDocument();
    expect(within(budgetsPanel).getByText("₹2,400 left")).toBeInTheDocument();
    expect(within(budgetsPanel).getByText("₹9,600 of ₹12,000 spent")).toBeInTheDocument();
    expect(within(budgetsPanel).getByText("Dining")).toBeInTheDocument();
    expect(within(budgetsPanel).getByText("Transport")).toBeInTheDocument();
    await user.click(
      within(budgetsPanel).getByRole("button", { name: "Show budget categories set 2 of 3" }),
    );
    expect(within(budgetsPanel).getByText("Utilities")).toBeInTheDocument();
    await user.click(
      within(budgetsPanel).getByRole("button", { name: "Show budget categories set 3 of 3" }),
    );
    expect(within(budgetsPanel).getByText("Health")).toBeInTheDocument();

    // Smart Save: Round-up concept (₹987 -> ₹1,000 -> +₹13 & interactive ₹350 -> ₹400 -> +₹50)
    await user.click(screen.getByRole("tab", { name: "Smart Save" }));
    expect(screen.getByText("₹987")).toBeInTheDocument();
    expect(screen.getByText("₹1,000")).toBeInTheDocument();
    expect(screen.getByText("+₹13")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Try ₹350 coffee" }));
    expect(screen.getByText("₹350")).toBeInTheDocument();
    expect(screen.getByText("₹400")).toBeInTheDocument();
    expect(screen.getByText("+₹50")).toBeInTheDocument();

    // Goals & Financial Plans
    await user.click(screen.getByRole("tab", { name: "Goals" }));
    await user.click(screen.getByRole("button", { name: "Add +₹4,000 goal contribution" }));
    expect(screen.getAllByText("₹26,000").length).toBeGreaterThanOrEqual(2);

    await user.click(screen.getByRole("tab", { name: "Financial Plans" }));
    expect(screen.getByRole("img", { name: "Goa beach trip" })).toHaveAttribute(
      "src",
      "/images/goa-trip.jpg",
    );
    expect(screen.getByText("Goa family trip")).toBeInTheDocument();
    expect(screen.getByText("Oct 12 to Oct 16 · Active plan")).toBeInTheDocument();
    expect(screen.getByText("Flights")).toBeInTheDocument();
    expect(screen.getByText("Stay")).toBeInTheDocument();
    expect(screen.getByText("Meals")).toBeInTheDocument();
    expect(screen.getByText("Cabs")).toBeInTheDocument();

    // Spensa delete Confirm & AI/MCP real brand icons
    expect(screen.getByRole("img", { name: "Claude icon" })).toHaveAttribute(
      "src",
      "/images/providers/claude.svg",
    );
    expect(screen.getByRole("img", { name: "ChatGPT icon" })).toHaveAttribute(
      "src",
      "/images/providers/chatgpt.svg",
    );
    expect(screen.getByRole("img", { name: "Gemini icon" })).toHaveAttribute(
      "src",
      "/images/providers/gemini.svg",
    );
    expect(screen.getByRole("img", { name: "MCP icon" })).toHaveAttribute(
      "src",
      "/images/providers/mcp.svg",
    );
    expect(screen.getByText("MCP tools")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Confirm" }));
    expect(
      screen.getByText(/Confirmed in preview\. The duplicate entry deletes only when confirmed\./i),
    ).toBeInTheDocument();

    // Privacy Mode & MCP scope
    const privacySwitch = screen.getByRole("switch", { name: /Privacy Mode/i });
    await user.click(privacySwitch);
    expect(screen.getByText("₹30,000")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Read + Propose" }));
    expect(screen.getByRole("button", { name: "Read + Propose" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Vehicles: photo next to Classic 350 -> auto-swaps / switches cleanly to Hyundai Creta (car)
    expect(screen.getByRole("heading", { name: /Track vehicle mileage/i })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Classic 350 motorcycle" })).toHaveAttribute(
      "src",
      "/images/vehicle-bike.jpg",
    );
    expect(screen.getByText("34.5 km/L")).toBeInTheDocument();
    expect(screen.getByText("₹2,100 / mo")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Twice a month" }));
    expect(screen.getByText("₹2,400 / mo")).toBeInTheDocument();
    expect(screen.getByText("Bike service receipt · Periodic check")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Show vehicle example: Hyundai Creta" }));
    expect(screen.getByRole("img", { name: "Hyundai Creta car" })).toHaveAttribute(
      "src",
      "/images/vehicle-car.jpg",
    );
    expect(screen.getByText("16.8 km/L")).toBeInTheDocument();
    expect(screen.getByText("₹6,800 / mo")).toBeInTheDocument();
    expect(screen.getByText("Car service receipt · 40k km service")).toBeInTheDocument();

    // FAQ
    const smartSaveFaq = screen.getByRole("button", {
      name: "How does Smart Save work, and does it move real money?",
    });
    await user.click(smartSaveFaq);
    expect(screen.getByText(/rounding a ₹987 expense to ₹1,000 to set aside ₹13/i)).toBeVisible();

    const gmailFaq = screen.getByRole("button", {
      name: "Does Gmail access scan all email or post transactions automatically?",
    });
    await user.click(gmailFaq);
    expect(screen.getByText(/Gmail sync is not active yet/i)).toBeVisible();
  });

  it("supports section ordering and toggling via config", () => {
    const customConfig: LandingContentConfig = {
      ...landingContent,
      storySections: [
        { ...landingContent.storySections[3]!, enabled: true },
        { ...landingContent.storySections[1]!, enabled: true },
        { ...landingContent.storySections[0]!, enabled: false },
      ],
    };

    render(<SpenmateLandingPage content={customConfig} />);
    expect(
      screen.queryByRole("heading", {
        name: "All your accounts and transactions in one clear view.",
      }),
    ).not.toBeInTheDocument();
  });

  it("has zero automated axe accessibility violations", async () => {
    const { container } = render(<SpenmateLandingPage content={landingContent} />);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });
});
