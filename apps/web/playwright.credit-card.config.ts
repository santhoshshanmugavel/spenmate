import { defineConfig, devices } from "@playwright/test";
import { creditCardTarget } from "./e2e/fixtures/credit-card-edit";

const target = creditCardTarget();
const runLabel = process.env.CC_E2E_RUN_LABEL ?? "verification";
if (!/^[a-z0-9-]+$/.test(runLabel)) throw new Error("Use a plain credit-card QA run label.");
const evidence = `test-results/credit-card-edit/${runLabel}`;

export default defineConfig({
  testDir: "./e2e",
  testMatch: "credit-card-edit.spec.ts",
  fullyParallel: false,
  forbidOnly: true,
  retries: 0,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  outputDir: `${evidence}/artifacts`,
  metadata: { creditCardIsolatedProject: target.projectId },
  reporter: [
    ["list"],
    ["json", { outputFile: `${evidence}/results.json` }],
    ["html", { outputFolder: `${evidence}/report`, open: "never" }],
  ],
  use: {
    baseURL: target.baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "off",
    timezoneId: "Asia/Kolkata",
    reducedMotion: "reduce",
    serviceWorkers: "block",
  },
  projects: [
    { name: "credit-card-desktop", use: { ...devices["Desktop Chrome"] } },
    // Chromium mobile emulation: no dependency on a shared WebKit installation.
    { name: "credit-card-mobile", use: { ...devices["Pixel 7"] } },
  ],
  // DevOps owns the separately provisioned stack and app. Never start/reset them here.
});
