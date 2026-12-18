import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { expect, test } from "./fixtures/auth";
import {
  LOCAL_SERVICE_KEY,
  LOCAL_SUPABASE_URL,
  QA_PASSWORD,
  createQAUser,
  deleteQAUser,
  signInViaUI,
} from "./fixtures/auth";

/**
 * Spenmate brand visual QA.
 *
 * Captures the customer-facing surfaces at the three approved web widths in
 * both themes and records, per screenshot: the final URL, horizontal
 * overflow, console/page errors and any visible legacy brand text.
 *
 * Screenshots are written outside the repository by default
 * (BRAND_QA_OUT), because they are evidence, not source.
 */

const OUT = process.env.BRAND_QA_OUT ?? path.join(process.cwd(), "test-results", "brand-visual");

const VIEWPORTS = [
  { name: "360", width: 360, height: 800 },
  { name: "768", width: 768, height: 1024 },
  { name: "1440", width: 1440, height: 900 },
] as const;

const THEMES = ["light", "dark"] as const;

type Theme = (typeof THEMES)[number];

interface Capture {
  route: string;
  path: string;
  viewport: string;
  theme: Theme;
  finalUrl: string;
  overflowPx: number;
  visibleLegacyBrand: string[];
  consoleErrors: string[];
  screenshot: string;
}

const PUBLIC_ROUTES = [
  ["landing", "/"],
  ["login", "/login"],
  ["signup", "/signup"],
  ["forgot-password", "/forgot-password"],
  ["reset-password", "/reset-password"],
  ["terms", "/terms"],
  ["privacy-policy", "/privacy-policy"],
] as const;

const APP_ROUTES = [
  ["home", "/home"],
  ["cash-flow", "/cash-flow"],
  ["settings", "/settings"],
  ["verify-2fa", "/verify-2fa"],
] as const;

async function applyTheme(page: import("@playwright/test").Page, theme: Theme) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await page.evaluate((t) => {
        localStorage.setItem("theme", t);
        document.documentElement.classList.toggle("dark", t === "dark");
        document.documentElement.style.colorScheme = t;
      }, theme);
      return;
    } catch (error) {
      if (!String(error).includes("Execution context was destroyed")) throw error;
      await page.waitForLoadState("domcontentloaded");
      await page.waitForTimeout(500);
    }
  }
  throw new Error("page kept navigating while applying the theme");
}

async function capture(
  page: import("@playwright/test").Page,
  captures: Capture[],
  errors: string[],
  route: string,
  routePath: string,
  viewport: (typeof VIEWPORTS)[number],
  theme: Theme,
) {
  errors.length = 0;
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await page.goto(routePath, { waitUntil: "load" });
  await page.waitForLoadState("networkidle", { timeout: 4_000 }).catch(() => {});
  await page.waitForTimeout(300);
  await applyTheme(page, theme);
  await page.waitForTimeout(200);

  const finalUrl = page.url();
  const overflowPx = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  const visibleLegacyBrand = await page.evaluate(() => {
    const matches = document.body.innerText.match(/\bSpencare\b/g) ?? [];
    return [...new Set(matches)];
  });
  const screenshot = path.join(OUT, `${theme}-${viewport.name}-${route}.png`);
  await page.screenshot({ path: screenshot, fullPage: true });

  captures.push({
    route,
    path: routePath,
    viewport: viewport.name,
    theme,
    finalUrl,
    overflowPx,
    visibleLegacyBrand,
    consoleErrors: [...errors],
    screenshot,
  });

  const context = `${route} at ${viewport.name} (${theme})`;
  expect(overflowPx, `${context}: horizontal overflow`).toBeLessThanOrEqual(1);
  expect(errors, `${context}: console errors`).toEqual([]);
  if (route !== "terms" && route !== "privacy-policy") {
    expect(visibleLegacyBrand, `${context}: visible legacy brand`).toEqual([]);
  }
}

test.describe("Spenmate brand visual QA", () => {
  test.setTimeout(240_000);

  test("captures public and authenticated surfaces at 360/768/1440 in light and dark", async ({
    page,
  }) => {
    mkdirSync(OUT, { recursive: true });
    const captures: Capture[] = [];
    const errors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(`console: ${msg.text()}`);
    });
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));

    // 1. Public surfaces, signed out.
    for (const theme of THEMES) {
      for (const viewport of VIEWPORTS) {
        for (const [name, routePath] of PUBLIC_ROUTES) {
          await capture(page, captures, errors, name, routePath, viewport, theme);
        }
      }
    }

    // 2. Authenticated surfaces.
    const email = `qa-brand-${Date.now()}@spencare.test`;
    const userId = await createQAUser(email, QA_PASSWORD);
    try {
      await signInViaUI(page, email, QA_PASSWORD);

      // Onboarding is the first authenticated surface; capture it before
      // marking onboarding complete.
      for (const theme of THEMES) {
        for (const viewport of VIEWPORTS) {
          await capture(page, captures, errors, "onboarding", "/onboarding", viewport, theme);
        }
      }

      const admin = createClient(LOCAL_SUPABASE_URL, LOCAL_SERVICE_KEY, {
        auth: { autoRefreshToken: false, persistSession: false },
      });
      const { error } = await admin
        .from("profiles")
        .update({ onboarding_completed_at: new Date().toISOString() })
        .eq("user_id", userId);
      if (error) throw new Error(`failed to complete onboarding for QA user: ${error.message}`);

      // Register a throwaway MCP client so the consent screen renders its
      // real state rather than the error page.
      const registration = await fetch("http://localhost:3000/oauth/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_name: "Spenmate Visual QA",
          redirect_uris: ["https://example.com/qa-callback"],
        }),
      });
      const client = (await registration.json()) as { client_id?: string };
      const authorizePath = client.client_id
        ? `/oauth/authorize?response_type=code&client_id=${client.client_id}` +
          `&redirect_uri=${encodeURIComponent("https://example.com/qa-callback")}` +
          `&code_challenge=${"A".repeat(43)}&code_challenge_method=S256&scope=read&state=qa`
        : "/oauth/authorize";

      for (const theme of THEMES) {
        for (const viewport of VIEWPORTS) {
          for (const [name, routePath] of APP_ROUTES) {
            await capture(page, captures, errors, name, routePath, viewport, theme);
          }
          await capture(page, captures, errors, "oauth-consent", authorizePath, viewport, theme);
        }
      }
    } finally {
      await deleteQAUser(userId);
    }

    writeFileSync(path.join(OUT, "summary.json"), JSON.stringify(captures, null, 2));
    console.log(`Captured ${captures.length} screenshots into ${OUT}`);
  });
});
