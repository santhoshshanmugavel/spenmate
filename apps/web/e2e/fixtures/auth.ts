import { test as base, expect, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";

export const LOCAL_SUPABASE_URL = "http://127.0.0.1:54321";
// Standard local dev anon key (safe to commit — only valid against local Supabase)
const LOCAL_ANON_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0";
// Standard local dev service-role key
export const LOCAL_SERVICE_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU";

export const QA_EMAIL = `qa-smoke-${Date.now()}@spencare.test`;
export const QA_PASSWORD = "SpencareQA2026!";

export type AuthFixtures = {
  loggedInPage: Page;
  qaEmail: string;
};

/** Create QA user directly via Supabase admin API, bypassing email confirmation. */
export async function createQAUser(email: string, password: string): Promise<string> {
  const admin = createClient(LOCAL_SUPABASE_URL, LOCAL_SERVICE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (error) throw new Error(`createQAUser failed: ${error.message}`);
  return data.user.id;
}

/** Delete QA user and all their data after a test run. */
export async function deleteQAUser(userId: string): Promise<void> {
  const admin = createClient(LOCAL_SUPABASE_URL, LOCAL_SERVICE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  await admin.auth.admin.deleteUser(userId);
}

/** Sign in via the UI and return a page already on /home. */
export async function signInViaUI(page: Page, email: string, password: string): Promise<void> {
  await page.goto("/login");
  await page.fill("#email", email);
  await page.fill("#password", password);
  // "Continue with Google" appears before the email/password submit when Google
  // OAuth is enabled in local Supabase; click the email form's own button by name.
  await page.getByRole('button', { name: 'Sign in' }).click();
  // After login the app redirects to /onboarding or /home
  await page.waitForURL(/\/(home|onboarding)/, { timeout: 15_000 });
}

export const test = base.extend<AuthFixtures>({
  qaEmail: async ({}, use) => {
    await use(QA_EMAIL);
  },
  loggedInPage: async ({ page }, use) => {
    const userId = await createQAUser(QA_EMAIL, QA_PASSWORD);
    await signInViaUI(page, QA_EMAIL, QA_PASSWORD);
    await use(page);
    await deleteQAUser(userId);
  },
});

export { expect };
