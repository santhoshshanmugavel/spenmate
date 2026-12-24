/**
 * Gmail Review — keyboard, live regions, axe, responsive/theme layout, contrast and timezone behaviour in a real browser.
 *
 * Real Chrome evidence for what jsdom cannot prove: focus order and containment, announcements via a MutationObserver
 * on live regions, axe-core including color-contrast, computed contrast of the direction badges / warning token in
 * light and dark, overflow at 375/768/1280, reduced-motion behaviour, and date handling across viewer timezones.
 * This is NOT a screen-reader test: no VoiceOver/NVDA/JAWS/TalkBack was driven.
 *
 * Same prerequisites as gmail-review-flow.spec.ts.
 */
import { test, expect, type Browser, type Page } from "@playwright/test";
import {
  activeElementInfo,
  announcements,
  clearAnnouncements,
  dbTransactions,
  dumpFailureDiagnostics,
  flushPendingQaCleanups,
  gotoReview,
  isServerAction,
  layoutMetrics,
  loginState,
  measureContrast,
  newReviewContext,
  runAxe,
  saveJson,
  seedReviewUser,
  shot,
  signInAndOpenReview,
  withSeededUser,
  type AxeSummary,
  type ReviewContextOptions,
  type SeededCandidate,
  type SeededReviewUser,
} from "./fixtures/gmail-review";
import { EXPENSE, INCOME, JPY_C, LARGE, LONG, NOAMOUNT, TRANSFER, UNKNOWN, USD_C } from "./fixtures/gmail-review-seeds";

const BASE_URL = process.env.E2E_BASE_URL ?? "http://localhost:3000";
test.setTimeout(180_000);
// Fail fast (with a call log) instead of waiting for the whole test timeout when an element never appears.
test.use({ actionTimeout: 15_000 });
// Playwright still runs afterEach after a timeout or failure; this removes any QA user the test body did not get to tear down.
test.afterEach(async ({}, testInfo) => {
  if (testInfo.status !== testInfo.expectedStatus) await dumpFailureDiagnostics(testInfo.title);
  await flushPendingQaCleanups();
});

function cand(user: SeededReviewUser, key: string): SeededCandidate {
  const c = user.candidates[key];
  if (!c) throw new Error(`seed candidate "${key}" missing`);
  return c;
}

async function openUser(browser: Browser, user: SeededReviewUser, opts: Partial<ReviewContextOptions> = {}) {
  const context = await newReviewContext(browser, { baseURL: BASE_URL, ...opts });
  const page = await context.newPage();
  await signInAndOpenReview(page, user);
  return { context, page };
}

const dlg = (page: Page) => page.getByRole("dialog");
const saveButton = (page: Page) => dlg(page).getByRole("button", { name: /^(Save as transaction|Saving…)$/ });

async function openSheet(page: Page, c: SeededCandidate) {
  await page.locator(`#review-candidate-${c.id}`).click();
  await expect(dlg(page)).toBeVisible();
  await expect(dlg(page).getByText("What was detected")).toBeVisible();
}

async function closeSheet(page: Page) {
  await page.keyboard.press("Escape");
  await expect(dlg(page)).toHaveCount(0);
}

async function pick(page: Page, field: "Account" | "Category", option: RegExp | string) {
  await dlg(page).getByRole("combobox", { name: field }).click();
  await page.getByRole("option", { name: option }).click();
}

/** Opens a Radix select with the keyboard and chooses an option by focusing it and pressing Enter. */
async function keyboardSelect(page: Page, field: "Account" | "Category", option: RegExp | string) {
  const trigger = dlg(page).getByRole("combobox", { name: field });
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.getByRole("option", { name: option }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("listbox")).toHaveCount(0);
}

function severe(axe: AxeSummary) {
  return axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
}

// ─────────────────────────────────────────── S7 keyboard ───────────────────────────────────────────

test.describe("S7 — keyboard", () => {
  test("S7a traversal reaches Review/Dismiss in order; the sheet contains focus; Escape returns focus to the opener", async ({ browser }) => {
    await withSeededUser({ label: "s7a", candidates: [EXPENSE, INCOME] }, async (user) => {
      const exp = cand(user, "exp");
      const inc = cand(user, "inc");
      const { context, page } = await openUser(browser, user);

      // Tab from the top of the document and record the focus order until the second card's Review button.
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      const stops: Array<{ tag: string; id: string; label: string; text: string }> = [];
      for (let i = 0; i < 60; i += 1) {
        await page.keyboard.press("Tab");
        const info = await activeElementInfo(page);
        stops.push({ tag: info.tag, id: info.id, label: info.label, text: info.text });
        if (info.id === `review-candidate-${inc.id}`) break;
      }
      saveJson("s07a-tab-order", stops);
      const ids = stops.map((s) => s.id);
      const expAt = ids.indexOf(`review-candidate-${exp.id}`);
      const incAt = ids.indexOf(`review-candidate-${inc.id}`);
      expect(expAt).toBeGreaterThan(-1);
      expect(incAt).toBeGreaterThan(expAt);
      // card 1: Review → Dismiss → (card 2) Review, with nothing focusable wedged between them
      expect.soft(incAt - expAt).toBe(2);
      expect.soft(stops[expAt + 1]!.label).toMatch(/^Dismiss/);

      // open with the keyboard
      await page.locator(`#review-candidate-${exp.id}`).focus();
      await page.keyboard.press("Enter");
      await expect(dlg(page)).toBeVisible();
      const initial = await activeElementInfo(page);
      saveJson("s07a-initial-focus-in-sheet", initial);
      expect.soft(initial.insideDialog).toBe(true);

      // focus is contained in both directions
      const forward: boolean[] = [];
      for (let i = 0; i < 16; i += 1) {
        await page.keyboard.press("Tab");
        forward.push((await activeElementInfo(page)).insideDialog);
      }
      const backward: boolean[] = [];
      for (let i = 0; i < 16; i += 1) {
        await page.keyboard.press("Shift+Tab");
        backward.push((await activeElementInfo(page)).insideDialog);
      }
      saveJson("s07a-containment", { forward, backward });
      expect(forward.every(Boolean)).toBe(true);
      expect(backward.every(Boolean)).toBe(true);

      // Escape closes and restores focus to the control that opened it
      await page.keyboard.press("Escape");
      await expect(dlg(page)).toHaveCount(0);
      expect.soft((await activeElementInfo(page)).id).toBe(`review-candidate-${exp.id}`);

      // Cancel button restores focus too
      await openSheet(page, exp);
      await dlg(page).getByRole("button", { name: "Cancel" }).click();
      await expect(dlg(page)).toHaveCount(0);
      expect.soft((await activeElementInfo(page)).id).toBe(`review-candidate-${exp.id}`);
      await context.close();
    });
  });

  test("S7b a complete accept using only the keyboard; focus then lands on the next card", async ({ browser }) => {
    await withSeededUser({ label: "s7b", candidates: [EXPENSE, INCOME] }, async (user) => {
      const exp = cand(user, "exp");
      const inc = cand(user, "inc");
      const { context, page } = await openUser(browser, user);
      await page.locator(`#review-candidate-${exp.id}`).focus();
      await page.keyboard.press("Enter");
      await expect(dlg(page)).toBeVisible();
      await keyboardSelect(page, "Category", /Shopping/);
      // submit with Enter from a text field (implicit form submission)
      await dlg(page).locator("#cf-review-description").focus();
      await page.keyboard.type("keyboard only");
      await page.keyboard.press("Enter");
      await expect(page.getByText("Transaction saved from Gmail.")).toBeVisible();
      await expect.poll(async () => (await activeElementInfo(page)).id).toBe(`review-candidate-${inc.id}`);
      const txs = await dbTransactions(user.userId);
      expect(txs).toHaveLength(1);
      expect.soft(txs[0]!.description).toBe("keyboard only");
      await context.close();
    });
  });

  test("S7c validation, one invalid field: Enter moves focus to it and announces the error", async ({ browser }) => {
    await withSeededUser({ label: "s7c", candidates: [EXPENSE] }, async (user) => {
      const { context, page } = await openUser(browser, user);
      await openSheet(page, cand(user, "exp"));
      await dlg(page).locator("#cf-review-description").focus();
      await clearAnnouncements(page);
      await page.keyboard.press("Enter"); // implicit submit with the category missing
      await expect(dlg(page).locator("#cf-review-category-error")).toBeVisible();
      expect.soft((await activeElementInfo(page)).id).toBe("cf-review-category");
      await expect.soft(dlg(page).locator("#cf-review-category")).toHaveAttribute("aria-invalid", "true");
      const heard = await announcements(page);
      saveJson("s07c-single-error-announcements", heard);
      expect.soft(heard.some((a) => a.kind === "alert" && /Select a category\./.test(a.text))).toBe(true);
      await context.close();
    });
  });

  test("S7c2 validation, several invalid fields: focus lands on an invalid field and every error is announced (documents the registration-order limitation)", async ({ browser }) => {
    await withSeededUser({ label: "s7c2", candidates: [NOAMOUNT] }, async (user) => {
      const { context, page } = await openUser(browser, user);
      await openSheet(page, cand(user, "noamt"));
      await dlg(page).locator("#cf-review-merchant").focus();
      await clearAnnouncements(page);
      await page.keyboard.press("Enter");
      await expect(dlg(page).locator("#cf-review-category-error")).toBeVisible();
      const focused = await activeElementInfo(page);
      const invalidIds = await dlg(page).locator('[aria-invalid="true"]').evaluateAll((els) => els.map((el) => el.id));
      const heard = await announcements(page);
      saveJson("s07c2-multi-error", { focusedId: focused.id, invalidIds, announced: heard.map((a) => a.text) });
      // The invariant a keyboard / screen-reader customer relies on: focus is on a field that is actually invalid,
      // and all of the problems are announced.
      expect(invalidIds).toContain(focused.id);
      for (const message of ["Select an account.", "Select a category.", "Enter an amount."]) {
        expect.soft(heard.some((a) => a.kind === "alert" && a.text.includes(message)), `announced: ${message}`).toBe(true);
      }
      // Observation (Low): React Hook Form focuses by registration order (register() inputs before Controller selects),
      // not DOM order, so with several errors focus lands on Amount although Account is first on the page.
      test.info().annotations.push({ type: "finding A3-focus-order (Low)", description: `focus on #${focused.id}; DOM-first invalid field is #cf-review-account; invalid: ${invalidIds.join(", ")}` });
      await context.close();
    });
  });
});

// ─────────────────────────────────────────── S8 live regions ───────────────────────────────────────────

test.describe("S8 — announcements", () => {
  test("S8a dismiss and failure paths are announced (count, toast, inline alert)", async ({ browser }) => {
    await withSeededUser({ label: "s8a", candidates: [EXPENSE, INCOME] }, async (user) => {
      const { context, page } = await openUser(browser, user);
      await clearAnnouncements(page);
      await page.getByRole("button", { name: /Dismiss asrin store/i }).click();
      await expect(page.getByText("Candidate dismissed.")).toBeVisible();
      await expect(page.getByText("1 pending transaction detected from Gmail. Review each one before saving.")).toBeVisible();
      const afterDismiss = await announcements(page);
      saveJson("s08a-after-dismiss", afterDismiss);
      expect.soft(afterDismiss.some((a) => a.text.includes("1 pending transaction detected from Gmail."))).toBe(true);
      expect.soft(afterDismiss.some((a) => a.text.includes("Candidate dismissed."))).toBe(true);

      // failure path: inline alert is announced as role=alert
      let failed = false;
      await page.route("**/cash-flow/review", async (route) => {
        if (isServerAction(route) && !failed) {
          failed = true;
          await route.abort("failed");
          return;
        }
        await route.continue();
      });
      await clearAnnouncements(page);
      await page.getByRole("button", { name: /Dismiss acme payroll/i }).click();
      await expect(page.getByRole("alert").filter({ hasText: "Couldn't dismiss this item" })).toBeVisible();
      const afterFailure = await announcements(page);
      saveJson("s08a-after-failure", afterFailure);
      expect.soft(afterFailure.some((a) => a.kind === "alert" && a.text.includes("Couldn't dismiss this item"))).toBe(true);
      await context.close();
    });
  });
});

// ─────────────────────────────────────────── S9 axe + contrast in real Chrome ───────────────────────────────────────────

for (const theme of ["light", "dark"] as const) {
  test.describe(`S9/S10 — axe, contrast and layout (${theme})`, () => {
    test(`S9a axe on every Review state, real Chrome ${theme}`, async ({ browser }) => {
      await withSeededUser({ label: `s9a-${theme}`, candidates: [EXPENSE, INCOME, TRANSFER, UNKNOWN, NOAMOUNT] }, async (user) => {
        const { context, page } = await openUser(browser, user, { colorScheme: theme });
        const results: Record<string, AxeSummary> = {};
        const contrast: Record<string, unknown> = {};

        results.list = await runAxe(page);
        contrast.list = await measureContrast(page, "main");
        await shot(page, `s09a-list-${theme}`);

        await openSheet(page, cand(user, "exp"));
        results.sheetExpense = await runAxe(page);
        contrast.sheetExpense = await measureContrast(page, '[role="dialog"]');
        await shot(page, `s09a-sheet-expense-${theme}`);

        await saveButton(page).click(); // validation errors visible
        await expect(dlg(page).locator("#cf-review-category-error")).toBeVisible();
        results.sheetValidation = await runAxe(page);
        contrast.sheetValidation = await measureContrast(page, '[role="dialog"]');
        await shot(page, `s09a-sheet-validation-${theme}`);

        let failed = false;
        await page.route("**/cash-flow/review", async (route) => {
          if (isServerAction(route) && !failed) {
            failed = true;
            await route.abort("failed");
            return;
          }
          await route.continue();
        });
        await pick(page, "Category", /Shopping/);
        await saveButton(page).click();
        await expect(dlg(page).getByRole("alert")).toBeVisible();
        results.sheetErrorAlert = await runAxe(page);
        contrast.sheetErrorAlert = await measureContrast(page, '[role="dialog"]');
        await shot(page, `s09a-sheet-error-${theme}`);
        await dlg(page).getByRole("button", { name: "Cancel" }).click();
        await expect(dlg(page)).toHaveCount(0);

        await openSheet(page, cand(user, "unk"));
        results.sheetUnknownWithWarnings = await runAxe(page);
        contrast.sheetUnknownWithWarnings = await measureContrast(page, '[role="dialog"]');
        await shot(page, `s09a-sheet-unknown-${theme}`);
        await closeSheet(page);

        await openSheet(page, cand(user, "trf"));
        results.sheetTransfer = await runAxe(page);
        await shot(page, `s09a-sheet-transfer-${theme}`);
        await closeSheet(page);

        saveJson(`s09a-axe-${theme}`, results);
        saveJson(`s09a-contrast-${theme}`, contrast);
        for (const [state, summary] of Object.entries(results)) {
          expect.soft(severe(summary), `${theme}/${state}: serious or critical axe violations`).toEqual([]);
        }
        // every measured text element must meet its required contrast
        for (const [state, rows] of Object.entries(contrast)) {
          const failing = (rows as Array<{ bucket: string }>).filter((r) => r.bucket === "violations");
          expect.soft(failing, `${theme}/${state}: color-contrast failures`).toEqual([]);
        }
        await context.close();
      });
    });

    test(`S9b axe on the masked list/sheet and the empty state, real Chrome ${theme}`, async ({ browser }) => {
      await withSeededUser({ label: `s9b-${theme}`, privacyMode: true, candidates: [EXPENSE, INCOME] }, async (user) => {
        const { context, page } = await openUser(browser, user, { colorScheme: theme });
        const results: Record<string, AxeSummary> = {};
        results.maskedList = await runAxe(page);
        await shot(page, `s09b-masked-list-${theme}`);
        await openSheet(page, cand(user, "exp"));
        results.maskedSheet = await runAxe(page);
        await shot(page, `s09b-masked-sheet-${theme}`);
        await closeSheet(page);
        await page.getByRole("button", { name: /^Dismiss this transaction/ }).first().click();
        await expect(page.getByText("Candidate dismissed.")).toBeVisible();
        await page.getByRole("button", { name: /^Dismiss this transaction/ }).first().click();
        await expect(page.getByText("All caught up")).toBeVisible();
        // Let the dismissal toast leave before auditing: axe would otherwise sample it mid-fade.
        await expect(page.getByText("Candidate dismissed.")).toHaveCount(0, { timeout: 10_000 });
        results.empty = await runAxe(page);
        await shot(page, `s09b-empty-${theme}`);
        saveJson(`s09b-axe-${theme}`, results);
        for (const [state, summary] of Object.entries(results)) {
          expect.soft(severe(summary), `${theme}/${state}: serious or critical axe violations`).toEqual([]);
        }
        await context.close();
      });
    });

    test(`S10a viewport matrix 375 / 768 / 1280 (${theme}): no horizontal overflow, targets, truncation, evidence screenshots`, async ({ browser }) => {
      await withSeededUser({ label: `s10a-${theme}`, candidates: [EXPENSE, INCOME, LARGE, LONG, NOAMOUNT, USD_C, JPY_C, UNKNOWN] }, async (user) => {
        const viewports = [
          { name: "375", width: 375, height: 812 },
          { name: "768", width: 768, height: 1024 },
          { name: "1280", width: 1280, height: 800 },
        ];
        const metrics: Record<string, unknown> = {};
        for (const vp of viewports) {
          const { context, page } = await openUser(browser, user, { colorScheme: theme, viewport: { width: vp.width, height: vp.height } });
          await expect(page.getByText("₹12,34,567.89")).toBeVisible(); // Indian digit grouping at lakh scale
          await expect(page.getByText("¥1,500").first()).toBeVisible(); // zero-decimal currency
          await expect(page.getByText("$19.99").first()).toBeVisible();
          const list = await layoutMetrics(page, "main");
          await shot(page, `s10a-list-${vp.name}-${theme}`, true);
          await openSheet(page, cand(user, "exp"));
          await page.waitForTimeout(400); // let the slide-in settle before measuring
          const sheet = await layoutMetrics(page, '[role="dialog"]');
          const sheetBox = await dlg(page).boundingBox();
          await shot(page, `s10a-sheet-${vp.name}-${theme}`);
          metrics[vp.name] = { list, sheet, sheetBox };
          expect.soft(list.horizontalOverflow, `${vp.name}/${theme}: list overflows horizontally`).toBe(false);
          expect.soft(sheet.horizontalOverflow, `${vp.name}/${theme}: sheet overflows horizontally`).toBe(false);
          if (sheetBox) expect.soft(sheetBox.width, `${vp.name}/${theme}: sheet wider than viewport`).toBeLessThanOrEqual(vp.width + 1);
          await context.close();
        }
        saveJson(`s10a-metrics-${theme}`, metrics);
      });
    });
  });
}

test("S10b direction badge, confidence and warning token contrast measured in real Chrome (light and dark)", async ({ browser }) => {
  await withSeededUser({ label: "s10b", candidates: [EXPENSE, INCOME, TRANSFER, UNKNOWN, NOAMOUNT] }, async (user) => {
    const out: Record<string, Array<{ text: string; ratio: number | null; expected: number | null; fg: string | null; bg: string | null; bucket: string }>> = {};
    for (const theme of ["light", "dark"] as const) {
      const { context, page } = await openUser(browser, user, { colorScheme: theme });
      const rows = await measureContrast(page, "main");
      out[theme] = rows
        .filter((r) => /Expense|Income|Transfer|confidence|Account required|Conflicting|Ambiguous|Unknown type/.test(r.text))
        .map((r) => ({ text: r.text.slice(0, 70), ratio: r.ratio, expected: r.expected, fg: r.fg, bg: r.bg, bucket: r.bucket }));
      await context.close();
    }
    saveJson("s10b-badge-contrast", out);
    for (const theme of ["light", "dark"] as const) {
      expect.soft(out[theme]!.length, `${theme}: badge/warning elements were measured`).toBeGreaterThan(3);
      for (const row of out[theme]!) {
        expect.soft(row.bucket, `${theme}: "${row.text}" ratio ${row.ratio}`).not.toBe("violations");
      }
    }
  });
});

test("S10c reduced motion: does the sheet respect prefers-reduced-motion? (records the computed animation)", async ({ browser }) => {
  await withSeededUser({ label: "s10c", candidates: [EXPENSE] }, async (user) => {
    const { context, page } = await openUser(browser, user, { reducedMotion: "reduce" });
    await page.locator(`#review-candidate-${cand(user, "exp").id}`).click();
    const probe = await page.evaluate(() => {
      const content = document.querySelector('[role="dialog"]') as HTMLElement | null;
      const overlay = document.querySelector("[data-slot='sheet-overlay'], [data-state='open'][class*='bg-black']") as HTMLElement | null;
      const read = (el: HTMLElement | null) => (el ? { animationName: getComputedStyle(el).animationName, animationDuration: getComputedStyle(el).animationDuration, transitionDuration: getComputedStyle(el).transitionDuration } : null);
      return { reducedMotionMatches: window.matchMedia("(prefers-reduced-motion: reduce)").matches, content: read(content), overlay: read(overlay) };
    });
    saveJson("s10c-reduced-motion", probe);
    test.info().annotations.push({ type: "finding (pre-existing, ui/sheet)", description: `reduced-motion sheet animation: ${JSON.stringify(probe.content)}` });
    expect(probe.reducedMotionMatches).toBe(true);
    await context.close();
  });
});

// ─────────────────────────────────────────── S11 timezones ───────────────────────────────────────────

const TIMEZONES = [
  "Asia/Kolkata",
  "America/New_York",
  "America/Los_Angeles",
  "Pacific/Honolulu",
  "Pacific/Kiritimati",
  "Pacific/Auckland",
  "Australia/Sydney",
  "Asia/Singapore",
  "Europe/London",
  "UTC",
];

test.describe("S11 — dates across viewer timezones", () => {
  test("S11a the calendar date shown in the list, the sheet and the date input never shifts with the viewer's timezone", async ({ browser }) => {
    const user = await seedReviewUser({ label: "s11a", candidates: [EXPENSE, INCOME, NOAMOUNT] });
    try {
      const state = await loginState(browser, BASE_URL, user);
      const observed: Array<Record<string, unknown>> = [];
      for (const tz of TIMEZONES) {
        const context = await newReviewContext(browser, { baseURL: BASE_URL, timezoneId: tz, storageState: state });
        const page = await context.newPage();
        await gotoReview(page);
        const listExpense = await page.locator("div.rounded-lg.border.bg-card", { has: page.locator(`#review-candidate-${cand(user, "exp").id}`) }).innerText();
        const listIncome = await page.locator("div.rounded-lg.border.bg-card", { has: page.locator(`#review-candidate-${cand(user, "inc").id}`) }).innerText();
        await openSheet(page, cand(user, "exp"));
        const sheetDateRow = await dlg(page).getByText("11 Dec 2026").count();
        const dateInput = await dlg(page).locator("#cf-review-date").inputValue();
        await closeSheet(page);
        // The no-date candidate falls back to "today": record the default and what the viewer's local / IST day actually is.
        await openSheet(page, cand(user, "noamt"));
        const defaultDate = await dlg(page).locator("#cf-review-date").inputValue();
        const days = await page.evaluate(() => ({
          local: new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()),
          ist: new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()),
          utc: new Date().toISOString().slice(0, 10),
        }));
        await closeSheet(page);
        observed.push({ tz, expenseCardShows11Dec: listExpense.includes("11 Dec 2026"), incomeCardShows1Jan: listIncome.includes("1 Jan 2026"), sheetEvidenceShows11Dec: sheetDateRow > 0, dateInput, noDateDefault: defaultDate, ...days });
        expect.soft(listExpense, `${tz}: expense date`).toContain("11 Dec 2026");
        expect.soft(listIncome, `${tz}: income date (year boundary)`).toContain("1 Jan 2026");
        expect.soft(sheetDateRow, `${tz}: sheet evidence date`).toBeGreaterThan(0);
        expect.soft(dateInput, `${tz}: date input`).toBe("2026-12-11");
        await context.close();
      }
      saveJson("s11a-timezone-matrix", observed);
    } finally {
      await user.cleanup();
    }
  });

  test("S11b the no-date default is the UTC day: wrong for an IST customer between 00:00 and 05:30 IST (pre-existing, quantified with a fixed clock)", async ({ browser }) => {
    await withSeededUser({ label: "s11b", candidates: [NOAMOUNT] }, async (user) => {
      const results: Array<Record<string, string>> = [];
      // 2026-12-22T20:30:00Z == 2026-12-23 02:00 IST: the IST calendar day is already the 23rd, the UTC day is still the 22nd.
      for (const [label, iso] of [
        ["IST 02:00 on 23 Dec (UTC still 22 Dec)", "2026-12-22T20:30:00Z"],
        ["IST 09:00 on 23 Dec (UTC 23 Dec)", "2026-12-23T03:30:00Z"],
      ] as const) {
        const context = await newReviewContext(browser, { baseURL: BASE_URL, timezoneId: "Asia/Kolkata" });
        const page = await context.newPage();
        await page.clock.setFixedTime(new Date(iso));
        await signInAndOpenReview(page, user);
        await openSheet(page, cand(user, "noamt"));
        const value = await dlg(page).locator("#cf-review-date").inputValue();
        const istDay = await page.evaluate(() => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()));
        results.push({ scenario: label, defaultDateInSheet: value, istCalendarDay: istDay, matches: String(value === istDay) });
        await context.close();
      }
      saveJson("s11b-default-date-window", results);
      test.info().annotations.push({ type: "finding BE-05 (pre-existing, same as HEAD)", description: JSON.stringify(results) });
    });
  });

  test("S11c an accepted date-only transaction (stored as IST midnight) is shown on which day by the Transactions page for viewers in other timezones", async ({ browser }) => {
    const user = await seedReviewUser({ label: "s11c", candidates: [EXPENSE] });
    try {
      const { context, page } = await openUser(browser, user);
      await openSheet(page, cand(user, "exp"));
      await pick(page, "Category", /Shopping/);
      await saveButton(page).click();
      await expect(page.getByText("Transaction saved from Gmail.")).toBeVisible();
      const state = await context.storageState();
      await context.close();
      const observed: Array<Record<string, string>> = [];
      for (const tz of ["Asia/Kolkata", "America/New_York", "Pacific/Honolulu", "Pacific/Kiritimati", "Australia/Sydney", "Europe/London"]) {
        const viewer = await newReviewContext(browser, { baseURL: BASE_URL, timezoneId: tz, storageState: state });
        const viewerPage = await viewer.newPage();
        await viewerPage.goto("/cash-flow/transactions");
        await expect(viewerPage.getByText("Asrin Store").first()).toBeVisible({ timeout: 20_000 });
        const text = (await viewerPage.locator("main").innerText()).replace(/\s+/g, " ");
        const at = text.indexOf("Asrin Store");
        observed.push({ viewerTimezone: tz, nearbyText: text.slice(Math.max(0, at - 120), at + 60) });
        await viewer.close();
      }
      saveJson("s11c-transactions-display-by-viewer-tz", observed);
      test.info().annotations.push({ type: "observation BE-06 (app-wide convention)", description: "see s11c-transactions-display-by-viewer-tz.json" });
    } finally {
      await user.cleanup();
    }
  });
});
