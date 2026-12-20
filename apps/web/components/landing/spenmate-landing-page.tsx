import { Instrument_Sans } from "next/font/google";
import type { LandingContentConfig } from "@/lib/landing-content";
import { LandingHeader } from "./landing-header";
import { LandingHero } from "./landing-hero";
import { LandingFeatureSection } from "./landing-feature-section";
import { LandingTrustSection } from "./landing-trust-section";
import { LandingFaq } from "./landing-faq";
import { LandingClosingCta } from "./landing-closing-cta";
import { LandingFooter } from "./landing-footer";
import styles from "./landing.module.css";

const instrumentSans = Instrument_Sans({
  weight: ["400", "500", "600", "700"],
  subsets: ["latin"],
  variable: "--font-landing-sans",
  display: "swap",
});

interface SpenmateLandingPageProps {
  content: LandingContentConfig;
}

export function SpenmateLandingPage({ content }: SpenmateLandingPageProps) {
  const activeStorySections = content.storySections.filter((section) => section.enabled);

  const structuredData = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        "@id": "https://spenmate.com/#organization",
        name: "Spenmate",
        url: "https://spenmate.com",
        logo: "https://spenmate.com/images/brand/spenmate-icon-bg.png",
        creator: {
          "@type": "Organization",
          name: "santhoshdesign.com",
          url: "https://santhoshdesign.com",
        },
      },
      {
        "@type": "WebSite",
        "@id": "https://spenmate.com/#website",
        name: "Spenmate",
        url: "https://spenmate.com",
        description: content.metadata.description,
        publisher: { "@id": "https://spenmate.com/#organization" },
      },
      {
        "@type": "SoftwareApplication",
        name: "Spenmate",
        applicationCategory: "FinanceApplication",
        operatingSystem: "Web, PWA",
        url: "https://spenmate.com",
        description: content.metadata.description,
        featureList: [
          "Safe-to-Spend calculation with planned commitments reserved",
          "Tracked bank, cash, credit card, and investment accounts",
          "CSV and PDF statement import review",
          "Gmail alert extraction queue with user confirmation",
          "Category budgets with alert thresholds and Telegram, Slack, or Email notifications",
          "Savings goals, Smart Save virtual round-ups, and Financial Plans",
          "Spensa AI assistant and MCP permissions with confirmation-first edits",
          "Vehicle mileage across bikes and cars, fuel fill-up tracking, and service receipts",
        ],
      },
      {
        "@type": "FAQPage",
        mainEntity: content.faq.items.map((item) => ({
          "@type": "Question",
          name: item.question,
          acceptedAnswer: {
            "@type": "Answer",
            text: item.answer,
          },
        })),
      },
    ],
  };

  return (
    <div className={`${instrumentSans.variable} ${styles.landingRoot} min-h-dvh`}>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(structuredData) }}
      />
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-[70] focus:rounded-lg focus:bg-[#7C3AED] focus:px-4 focus:py-2.5 focus:text-sm focus:font-semibold focus:text-white focus:outline-none"
      >
        Skip to content
      </a>

      <LandingHeader
        brandName={content.brandName}
        signInCta={content.header.signInCta}
        primaryCta={content.header.primaryCta}
      />

      <main id="main-content">
        <LandingHero hero={content.hero} />

        <div>
          {activeStorySections.map((section) => (
            <LandingFeatureSection
              key={section.id}
              section={section}
              keepCurrentScene={content.keepCurrentScene}
              upcomingScene={content.upcomingScene}
              budgetsGoalsPlansScene={content.budgetsGoalsPlansScene}
              spensaMcpScene={content.spensaMcpScene}
              vehiclesAnalyticsScene={content.vehiclesAnalyticsScene}
            />
          ))}
        </div>

        <LandingTrustSection trust={content.trust} />
        <LandingFaq faq={content.faq} />
        <LandingClosingCta closingCta={content.closingCta} />
      </main>

      <LandingFooter footer={content.footer} />
    </div>
  );
}
