import { test, expect } from "./fixtures/auth";
import { createQAUser, deleteQAUser, signInViaUI } from "./fixtures/auth";

const UNIQUE_EMAIL = () => `qa-auth-${Date.now()}@spencare.test`;
const PASSWORD = "SpencareQA2026!";

test.describe("Authentication", () => {
  test("sign up with email creates account and lands on onboarding or home", async ({ page }) => {
    const email = UNIQUE_EMAIL();
    await page.goto("/signup");
    await page.fill("#email", email);
    await page.fill("#password", PASSWORD);
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.waitForURL(/\/(home|onboarding)/, { timeout: 15_000 });
    expect(page.url()).toMatch(/\/(home|onboarding)/);

    // Cleanup
    const admin = (await import("@supabase/supabase-js")).createClient(
      "http://127.0.0.1:54321",
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU",
      { auth: { autoRefreshToken: false, persistSession: false } },
    );
    const { data } = await admin.auth.admin.listUsers();
    const user = data.users.find((u) => u.email === email);
    if (user) await admin.auth.admin.deleteUser(user.id);
  });

  test("login with valid credentials redirects to home", async ({ page }) => {
    const email = UNIQUE_EMAIL();
    const userId = await createQAUser(email, PASSWORD);
    try {
      await signInViaUI(page, email, PASSWORD);
      expect(page.url()).toMatch(/\/(home|onboarding)/);
    } finally {
      await deleteQAUser(userId);
    }
  });

  test("login with wrong password shows error, stays on /login", async ({ page }) => {
    const email = UNIQUE_EMAIL();
    const userId = await createQAUser(email, PASSWORD);
    try {
      await page.goto("/login");
      await page.fill("#email", email);
      await page.fill("#password", "WrongPassword1!");
      await page.click('button[type="submit"]');
      // Stay on login; an error message appears
      await page.waitForSelector('[role="alert"]', { timeout: 8_000 });
      expect(page.url()).toContain("/login");
    } finally {
      await deleteQAUser(userId);
    }
  });

  test("authenticated user can log out and is redirected to /login", async ({ loggedInPage: page }) => {
    // Fresh test users have no profile → they land on /onboarding, where
    // "Sign out" is a plain visible button (not hidden inside a nav-rail popup).
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.waitForURL(/\/login/, { timeout: 10_000 });
    expect(page.url()).toContain("/login");
  });

  test("protected route /home redirects unauthenticated user to /login", async ({ page }) => {
    await page.goto("/home");
    await page.waitForURL(/\/login/, { timeout: 10_000 });
    expect(page.url()).toContain("/login");
  });
});
