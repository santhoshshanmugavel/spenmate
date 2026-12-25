import { mkdirSync } from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import type { Locator } from "@playwright/test";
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
// 640px is the 200%-browser-zoom equivalent of a 1280px window, and 320px the
// 400% equivalent; headless engines expose no browser-chrome zoom control, so
// these reflow widths are the standards-equivalent test.
const MOBILE_WIDTHS = [320, 360, 375, 390, 430, 640];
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
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await page.goto("/home", { waitUntil: "load" });
      break;
    } catch (error) {
      // WebKit can still be completing the post-sign-in client redirect.
      if (!String(error).includes("interrupted by another navigation") || attempt === 2) {
        throw error;
      }
      await page.waitForTimeout(300);
    }
  }
  await page.waitForLoadState("networkidle", { timeout: 4_000 }).catch(() => {});
  await page.evaluate(() => document.fonts.ready);
}

/** Bounding box after two identical samples (WebKit can briefly detach during re-render). */
async function measureBox(locator: Locator) {
  await expect(locator).toBeVisible();
  let previous: { x: number; y: number; width: number; height: number } | null = null;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const box = await locator.boundingBox();
    if (
      box &&
      previous &&
      Math.abs(box.x - previous.x) < 0.5 &&
      Math.abs(box.y - previous.y) < 0.5 &&
      Math.abs(box.width - previous.width) < 0.5 &&
      Math.abs(box.height - previous.height) < 0.5
    ) {
      return box;
    }
    previous = box;
    await locator.page().waitForTimeout(100);
  }
  throw new Error("element never produced a stable bounding box");
}

/** Asserts a keyboard-focused control keeps a visible system-color indicator. */
async function expectForcedFocus(locator: Locator, label: string) {
  await expect(locator, `${label} is focused`).toBeFocused();
  const style = await locator.evaluate((el) => {
    const computed = getComputedStyle(el);
    return {
      matchesFocusVisible: el.matches(":focus-visible"),
      outlineStyle: computed.outlineStyle,
      outlineWidth: computed.outlineWidth,
      outlineColor: computed.outlineColor,
      boxShadow: computed.boxShadow,
    };
  });
  expect(style.matchesFocusVisible, `${label} matches :focus-visible`).toBe(true);
  expect(style.outlineStyle, `${label} outline style`).not.toBe("none");
  expect(Number.parseFloat(style.outlineWidth), `${label} outline width`).toBeGreaterThanOrEqual(2);
  expect(style.outlineColor, `${label} outline color is not transparent`).not.toMatch(
    /rgba?\(0,\s*0,\s*0,\s*0\)/,
  );
  expect(style.boxShadow, `${label} box-shadow ring is suppressed`).toBe("none");
}

/** Tabs until the focused element's name matches, returning it. */
async function tabUntil(page: import("@playwright/test").Page, name: RegExp, max = 14) {
  for (let attempt = 0; attempt < max; attempt += 1) {
    const label = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      return (el?.getAttribute("aria-label") ?? el?.textContent ?? "").trim();
    });
    if (name.test(label)) return page.locator(":focus");
    await page.keyboard.press("Tab");
  }
  throw new Error(`Tab never reached ${name}`);
}

test.describe("Spenmate responsive navigation", () => {
  // Viewports are set explicitly, so run one engine at a time:
  // NAV_BROWSER=webkit ... --project=mobile
  const requiredBrowser = process.env.NAV_BROWSER ?? "chromium";
  test.skip(({ browserName }) => browserName !== requiredBrowser, `requires ${requiredBrowser}`);
  // No single action may consume the whole test budget (WebKit dev-server loads).
  test.use({ actionTimeout: 20_000 });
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

            const navBox = await measureBox(bottomNav);
            const slots = bottomNav.locator(":scope > ul > li");
            expect(await slots.count(), `slots at ${width}px`).toBe(5);

            for (let i = 0; i < 5; i += 1) {
              const box = await measureBox(slots.nth(i));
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
              const box = await measureBox(sheetLinks.nth(i));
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
      await page.waitForTimeout(250);
      await page.screenshot({ path: path.join(OUT, "active-more-vehicles.png") });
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
      const lastBox = await measureBox(lastDestination);
      expect(lastBox!.y + lastBox!.height).toBeLessThanOrEqual(481);
      await page.keyboard.press("Escape");

      // Accessibility-tree structure (the strongest available substitute for a
      // real screen-reader session in this environment).
      await gotoHome(page, 360);
      const navSnapshot = await page.getByTestId("bottom-nav").ariaSnapshot();
      expect(navSnapshot).toContain('navigation "Primary"');
      expect(navSnapshot).toContain('"Home"');
      await page.getByRole("button", { name: /more destinations/i }).click();
      const sheetSnapshot = await page.getByRole("dialog").ariaSnapshot();
      expect(sheetSnapshot).toContain('"More"');
      expect(sheetSnapshot).toContain('"Settings"');
      await page.keyboard.press("Escape");

      // 200% user text size: rem-based labels wrap (never ellipsize) and the
      // in-flow bar reserves its real height.
      await page.setViewportSize({ width: 320, height: 900 });
      await page.goto("/home", { waitUntil: "load" });
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "32px";
      });

      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
        "document overflow at 200% text",
      ).toBeLessThanOrEqual(1);

      const scaledNav = page.getByTestId("bottom-nav");
      const scaledNavBox = await measureBox(scaledNav);
      const scaledSlots = scaledNav.locator(":scope > ul > li");
      let wrapped = false;
      for (let i = 0; i < 5; i += 1) {
        const box = await measureBox(scaledSlots.nth(i));
        expect(box!.x).toBeGreaterThanOrEqual(scaledNavBox!.x - 1);
        expect(box!.x + box!.width).toBeLessThanOrEqual(scaledNavBox!.x + scaledNavBox!.width + 1);
        const label = scaledSlots.nth(i).locator("a > span:last-child, button > span:last-child");
        const metrics = await label.evaluate((el) => {
          const style = getComputedStyle(el);
          return {
            scrollWidth: el.scrollWidth,
            clientWidth: el.clientWidth,
            scrollHeight: el.scrollHeight,
            clientHeight: el.clientHeight,
            lineHeight: Number.parseFloat(style.lineHeight),
            textOverflow: style.textOverflow,
          };
        });
        expect(metrics.textOverflow, `scaled slot ${i} ellipsis`).not.toBe("ellipsis");
        expect(metrics.scrollWidth, `scaled slot ${i} clipped text`).toBeLessThanOrEqual(
          metrics.clientWidth + 1,
        );
        expect(metrics.scrollHeight, `scaled slot ${i} vertical clip`).toBeLessThanOrEqual(
          metrics.clientHeight + 1,
        );
        if (metrics.scrollHeight > metrics.lineHeight * 1.5) wrapped = true;
      }
      // Wrapping at 320px only happens if the label font (and spacing) scaled:
      // the default 11px labels fit on one line. This fails if the label
      // regresses to a fixed px size.
      expect(wrapped, "at least one label wraps at 200% text").toBe(true);
      await page.screenshot({ path: path.join(OUT, "200pct-320-bar.png") });

      const mainBox = await measureBox(page.locator("main"));
      expect(mainBox!.y + mainBox!.height).toBeLessThanOrEqual(scaledNavBox!.y + 1);

      await scaledNav.getByRole("button", { name: /more destinations/i }).click();
      await page.waitForTimeout(250);
      await page.screenshot({ path: path.join(OUT, "200pct-320-more.png") });
      const scaledSettings = page.getByRole("dialog").getByRole("link", { name: "Settings" });
      await scaledSettings.scrollIntoViewIfNeeded();
      const scaledSettingsBox = await measureBox(scaledSettings);
      expect(scaledSettingsBox!.y + scaledSettingsBox!.height).toBeLessThanOrEqual(901);
      await page.keyboard.press("Escape");

      await page.evaluate(() => {
        document.documentElement.style.fontSize = "";
      });

      // Spensa's unconfigured state: this QA user has no AI provider key, so
      // the destination must explain the situation and route to setup rather
      // than dead-end. No provider is called.
      await page.setViewportSize({ width: 360, height: 900 });
      // Wait on the composer, not the load event: the chat page keeps
      // background connections open, which can delay "load" indefinitely.
      await page.goto("/spensa/new", { waitUntil: "domcontentloaded", timeout: 30_000 });
      const composer = page.getByPlaceholder(/ask spensa/i);
      await expect(composer).toBeVisible();
      const send = page.getByRole("button", { name: "Send" });
      // Retry across hydration: filling before React attaches would leave the
      // controlled textarea empty and Send disabled.
      await expect(async () => {
        await composer.fill("Hello Spensa");
        await expect(send).toBeEnabled({ timeout: 1_000 });
      }).toPass({ timeout: 15_000 });
      await send.click();
      const connectProvider = page.getByRole("link", { name: "Connect a provider" });
      await expect(connectProvider).toBeVisible({ timeout: 20_000 });
      await expect(connectProvider).toHaveAttribute("href", "/settings/ai");

      // Forced-colors (Windows high contrast), Chromium only: WebKit/Firefox
      // do not support Playwright's forcedColors emulation.
      if (requiredBrowser === "chromium") {
        await page.setViewportSize({ width: 360, height: 900 });
        await page.goto("/home", { waitUntil: "domcontentloaded" });
        await page.emulateMedia({ forcedColors: "active" });
        expect(
          await page.evaluate(() => matchMedia("(forced-colors: active)").matches),
          "forced-colors media query is active",
        ).toBe(true);

        const bottomNav = page.getByTestId("bottom-nav");
        await expect(bottomNav).toBeVisible();
        await expect(bottomNav.getByRole("link", { name: "Home" })).toHaveAttribute(
          "aria-current",
          "page",
        );
        await page.screenshot({ path: path.join(OUT, "forced-colors-360-bar.png") });

        // Deterministic keyboard focus: land on Goals, then Tab to More.
        await bottomNav.getByRole("link", { name: "Goals" }).focus();
        await page.keyboard.press("Tab");
        const moreTrigger = page.getByRole("button", { name: /more destinations/i });
        await expectForcedFocus(moreTrigger, "bottom-nav More trigger");

        await page.keyboard.press("Enter");
        const dialog = page.getByRole("dialog");
        await expect(dialog).toBeVisible();
        // Wait for the opening animation before asserting/capturing contents.
        await dialog.evaluate(async (el) => {
          await Promise.all(
            el.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => {})),
          );
        });
        await page.screenshot({ path: path.join(OUT, "forced-colors-360-more.png") });

        await expectForcedFocus(await tabUntil(page, /^Plans$/), "More sheet destination");
        await expectForcedFocus(await tabUntil(page, /^Close$/), "More sheet close button");

        await page.keyboard.press("Escape");
        await expect(dialog).toBeHidden();
        await expect(moreTrigger).toBeFocused();

        // Desktop rail destination, still under forced colors.
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto("/home", { waitUntil: "domcontentloaded" });
        const railLinks = page.getByTestId("navigation-rail").getByRole("link");
        await railLinks.first().focus();
        await page.keyboard.press("Tab");
        await expectForcedFocus(railLinks.nth(1), "desktop rail destination");
        await page.screenshot({ path: path.join(OUT, "forced-colors-1440-rail.png") });

        await page.emulateMedia({ forcedColors: "none" });
      }
    } finally {
      await deleteQAUser(userId, email);
    }
  });
});
