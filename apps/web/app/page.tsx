import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { landingContent } from "@/lib/landing-content";
import { BRAND_APPLE_ICON_SRC, BRAND_ICON_192_SRC, BRAND_MARK_SRC } from "@/lib/brand";
import { SpenmateLandingPage } from "@/components/landing/spenmate-landing-page";

export const metadata: Metadata = {
  metadataBase: new URL("https://spenmate.com"),
  title: {
    absolute: landingContent.metadata.title,
  },
  description: landingContent.metadata.description,
  applicationName: landingContent.brandName,
  keywords: [
    "Spenmate",
    "Safe to Spend calculator",
    "personal finance planner",
    "budget and upcoming bills tracker",
    "Smart Save round up",
    "vehicle fuel mileage tracker",
    "AI personal finance assistant",
    "personal finance web app PWA",
  ],
  authors: [{ name: "Santhosh", url: "https://santhoshdesign.com" }],
  creator: "Spenmate",
  publisher: "Spenmate",
  alternates: {
    canonical: "/",
  },
  icons: {
    icon: [
      { url: BRAND_ICON_192_SRC, sizes: "192x192", type: "image/png" },
      { url: BRAND_MARK_SRC, type: "image/svg+xml" },
    ],
    apple: [{ url: BRAND_APPLE_ICON_SRC }],
    shortcut: [BRAND_ICON_192_SRC],
  },
  openGraph: {
    type: "website",
    locale: "en_IN",
    url: "https://spenmate.com",
    siteName: "Spenmate",
    title: landingContent.metadata.title,
    description: landingContent.metadata.description,
  },
  twitter: {
    card: "summary_large_image",
    title: landingContent.metadata.title,
    description: landingContent.metadata.description,
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-image-preview": "large",
      "max-snippet": -1,
      "max-video-preview": -1,
    },
  },
};

/**
 * Public Spenmate landing page for signed-out visitors.
 * Signed-in visitors continue directly to `/home` (while middleware
 * also preserves `/onboarding` and `/verify-2fa` gates when applicable).
 *
 * Host note: this is the marketing page on the apex (spenmate.com), the legacy
 * host, Vercel previews and localhost. On the app host (app.spenmate.com)
 * proxy.ts redirects "/" to the application entry (/login or /home) BEFORE this
 * page renders -- see `resolveAppRoot` in lib/hosts.ts.
 */
export default async function RootPage() {
  let isSignedIn = false;
  try {
    const supabase = await createServerSupabaseClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    isSignedIn = Boolean(user);
  } catch {
    isSignedIn = false;
  }

  if (isSignedIn) {
    redirect("/home");
  }

  return <SpenmateLandingPage content={landingContent} />;
}
