import { mkdirSync } from "node:fs";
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
 * Responsive navigation regression.
 *
 * The old mobile bar rendered eight destinations in one row. Document-level
 * overflow stayed at 0 while labels clipped and the last items sat outside the
 * bar, so this spec measures each control against the navigation's own box.
 * It also proves every destination is reachable, including those inside the
 * More sheet, and checks keyboard dismissal + focus restoration.
 */

const OUT = process.env.NAV_QA_OUT ?? path.join(process.cwd(), "test-results", "mobile-navigation");
const MOBILE_WIDTHS = [320, 360, 375, 390, 430];
const ALL_WIDTHS = [...MOBILE_WIDTHS, 768, 1024, 1440];
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];

const SECONDARY_DESTINATIONS = [
  { label: "Plans", href: "/plans" },
  { label: "Smart Save", href: "/smart-save" },
  { label: "Vehicles", href: "/vehicles" },
  { label: "Settings", href: "/settings/profile" },
];

async function applyTheme(page: import("@playwright/test").Page, theme: Theme) {
  await page.evaluate((t) => {
    localStorage.setItem("theme", t);
    document.documentElement.classList.toggle("dark", t === "dark");
    document.documentElement.style.colorScheme = t;
  }, theme);
}

async function gotoHome(page: import("@playwright/test").Page, width: number) {
  await page.setViewportSize({ width, height: 900 });
  await page.goto("/home", { waitUntil: "load" });
  await page.waitForLoadState("networkidle", { timeout: 4_000 }).catch(() => {});
  await page.evaluate(() => document.fonts.ready);
}

test.describe("Spenmate responsive navigation", () => {
  // Viewports are set explicitly, so run once in Chromium rather than once per project.
  test.skip(({ browserName }) => browserName !== "chromium", "Chromium evidence only");
  test.setTimeout(300_000);

  test("keeps every destination reachable and unclipped from 320px to 1440px", async ({ page }) => {
    mkdirSync(OUT, { recursive: true });
    const email = `qa-nav-${Date.now()}@spencare.test`;
    const userId = await createQAUser(email, QA_PASSWORD);
    try {
      await signInViaUI(page, email, QA_PASSWORD);
      const admin = createClient(LOCAL_SUPABASE_URL, LOCAL_SERVICE_KEY, {
        auth: { autoRefreshToken: false, persistSession: false },
      });
      const { error } = await admin
        .from("profiles")
        .update({ onboarding_completed_at: new Date().toISOString() })
        .eq("user_id", userId);
      if (error) throw new Error(`failed to complete onboarding: ${error.message}`);

      for (const theme of THEMES) {
        for (const width of ALL_WIDTHS) {
          await gotoHome(page, width);
          await applyTheme(page, theme);

          const bottomNav = page.getByTestId("bottom-nav");
          const rail = page.getByTestId("navigation-rail");

          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
            ),
            `document overflow at ${width}px`,
          ).toBeLessThanOrEqual(1);

          if (width < 768) {
            await expect(bottomNav).toBeVisible();
            await expect(rail).toBeHidden();

            const navBox = await bottomNav.boundingBox();
            const slots = bottomNav.locator(":scope > ul > li");
            expect(await slots.count(), `slots at ${width}px`).toBe(5);

            for (let i = 0; i < 5; i += 1) {
              const box = await slots.nth(i).boundingBox();
              expect(box, `slot ${i} box at ${width}px`).not.toBeNull();
              expect(box!.x, `slot ${i} left at ${width}px`).toBeGreaterThanOrEqual(navBox!.x - 1);
              expect(
                box!.x + box!.width,
                `slot ${i} right at ${width}px (internal clipping)`,
              ).toBeLessThanOrEqual(navBox!.x + navBox!.width + 1);
              expect(box!.height, `slot ${i} touch height at ${width}px`).toBeGreaterThanOrEqual(44);
              const label = slots.nth(i).locator("a > span:last-child, button > span:last-child");
              const labelClipped = await label.evaluate(
                (el) => el.scrollWidth > el.clientWidth + 1,
              );
              expect(labelClipped, `slot ${i} label truncated at ${width}px`).toBe(false);
            }

            const metrics = await bottomNav.evaluate((el) => ({
              scrollWidth: el.scrollWidth,
              clientWidth: el.clientWidth,
            }));
            expect(metrics.scrollWidth, `nav scroll at ${width}px`).toBeLessThanOrEqual(
              metrics.clientWidth + 1,
            );

            const controls = bottomNav.locator(":scope > ul > li a, :scope > ul > li button");
            expect(await controls.count()).toBe(5);
            for (let i = 0; i < 5; i += 1) {
              const control = controls.nth(i);
              const name = (await control.getAttribute("aria-label")) ?? (await control.innerText());
              expect(name?.trim(), `accessible name ${i} at ${width}px`).toBeTruthy();
            }

            await page.screenshot({ path: path.join(OUT, `${theme}-${width}-bar.png`) });

            await page.getByRole("button", { name: /more destinations/i }).click();
            const dialog = page.getByRole("dialog");
            await expect(dialog).toBeVisible();
            const sheetLinks = dialog.getByRole("link");
            expect(await sheetLinks.count()).toBe(4);
            const viewportHeight = page.viewportSize()!.height;
            for (let i = 0; i < 4; i += 1) {
              await sheetLinks.nth(i).scrollIntoViewIfNeeded();
              const box = await sheetLinks.nth(i).boundingBox();
              expect(box, `sheet item ${i} at ${width}px`).not.toBeNull();
              expect(box!.x).toBeGreaterThanOrEqual(-1);
              expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
              expect(box!.y).toBeGreaterThanOrEqual(-1);
              expect(box!.y + box!.height).toBeLessThanOrEqual(viewportHeight + 1);
              expect(box!.height).toBeGreaterThanOrEqual(44);
            }
            await page.screenshot({ path: path.join(OUT, `${theme}-${width}-more.png`) });
            await page.keyboard.press("Escape");
            await expect(dialog).toBeHidden();

            if (theme === "light") {
              for (const destination of SECONDARY_DESTINATIONS) {
                await gotoHome(page, width);
                await page.getByRole("button", { name: /more destinations/i }).click();
                await page.getByRole("dialog").getByRole("link", { name: destination.label }).click();
                await expect(page).toHaveURL(
                  new RegExp(`${destination.href.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`),
                  { timeout: 15_000 },
                );
              }
            }
          } else {
            await expect(bottomNav).toBeHidden();
            await expect(rail).toBeVisible();
            expect(await rail.getByRole("link").count()).toBe(8);
            await page.screenshot({ path: path.join(OUT, `${theme}-${width}-rail.png`) });
          }
        }
      }

      // Keyboard dismissal and focus restoration on the narrowest width.
      await gotoHome(page, 360);
      const trigger = page.getByRole("button", { name: /more destinations/i });
      await trigger.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toBeHidden();
      await expect(trigger).toBeFocused();

      // Direct route load marks the More trigger and the sheet row as current.
      await page.goto("/vehicles", { waitUntil: "load" });
      await expect(
        page.getByRole("button", { name: /current section: vehicles/i }),
      ).toBeVisible();
      await page.getByRole("button", { name: /current section: vehicles/i }).click();
      await expect(
        page.getByRole("dialog").getByRole("link", { name: "Vehicles" }),
      ).toHaveAttribute("aria-current", "page");
      await page.keyboard.press("Escape");

      // A primary bar destination navigates too.
      await gotoHome(page, 360);
      await page.getByTestId("bottom-nav").getByRole("link", { name: "Goals" }).click();
      await expect(page).toHaveURL(/\/goals$/, { timeout: 15_000 });

      // Browser back/forward, including active state and sheet dismissal.
      await gotoHome(page, 360);
      await page.getByRole("button", { name: /more destinations/i }).click();
      await page.getByRole("dialog").getByRole("link", { name: "Vehicles" }).click();
      await expect(page).toHaveURL(/\/vehicles$/, { timeout: 15_000 });
      await expect(page.getByRole("dialog")).toHaveCount(0);

      await page.goBack();
      await expect(page).toHaveURL(/\/home$/);
      await expect(
        page.getByTestId("bottom-nav").getByRole("link", { name: "Home" }),
      ).toHaveAttribute("aria-current", "page");

      await page.goForward();
      await expect(page).toHaveURL(/\/vehicles$/);
      await expect(
        page.getByRole("button", { name: /current section: vehicles/i }),
      ).toBeVisible();

      // Short viewport: the sheet scrolls instead of pushing destinations out.
      await page.setViewportSize({ width: 360, height: 480 });
      await page.goto("/home", { waitUntil: "load" });
      await page.getByRole("button", { name: /more destinations/i }).click();
      const lastDestination = page.getByRole("dialog").getByRole("link", { name: "Settings" });
      await lastDestination.scrollIntoViewIfNeeded();
      const lastBox = await lastDestination.boundingBox();
      expect(lastBox!.y + lastBox!.height).toBeLessThanOrEqual(481);
    } finally {
      await deleteQAUser(userId);
    }
  });
});
