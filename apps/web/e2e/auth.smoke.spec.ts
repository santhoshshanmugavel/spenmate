import { test, expect } from "./fixtures/auth";
import {
  clearLocalLoginRateLimit,
  clearLocalSignupRateLimit,
  createQAUser,
  deleteQAUser,
  deleteQAUserByEmail,
  exhaustLocalLoginRateLimit,
  getLocalAuthCapabilities,
  runWithCleanup,
  signInViaUI,
} from "./fixtures/auth";
import type { Page, Request } from "@playwright/test";
import { randomUUID } from "node:crypto";

const UNIQUE_EMAIL = () => `qa-auth-${randomUUID()}@spencare.test`;
const PASSWORD = "SpencareQA2026!";
const INVALID_CREDENTIALS_MESSAGE = "Incorrect email or password.";

function trackServerActions(page: Page) {
  const requests: Request[] = [];
  const onRequest = (request: Request) => {
    if (request.headers()["next-action"]) requests.push(request);
  };
  page.on("request", onRequest);

  return {
    requests,
    stop: () => page.off("request", onRequest),
  };
}

async function expectUnsafeRedirectRejected(page: Page, redirectTarget: string) {
  const email = UNIQUE_EMAIL();
  const userId = await createQAUser(email, PASSWORD);
  await runWithCleanup(
    async () => {
      await page.goto(`/login?redirect=${encodeURIComponent(redirectTarget)}`);
      await page.getByLabel("Email").fill(email);
      await page.getByLabel("Password").fill(PASSWORD);
      await page.getByRole("button", { name: "Sign in" }).click();
      await page.waitForURL(/\/(home|onboarding)/, { timeout: 15_000 });

      const url = new URL(page.url());
      expect(url.origin).toBe("http://localhost:3000");
      expect(url.href).not.toContain("evil.example");
    },
    [
      () => clearLocalLoginRateLimit(email),
      () => deleteQAUser(userId, email),
    ],
  );
}

test.describe("Authentication", () => {
  test("sign up with email creates account and lands on onboarding or home", async ({ page }) => {
    const email = UNIQUE_EMAIL();
    const signupTestClientKey = `qa-e2e-${randomUUID()}`;
    await runWithCleanup(
      async () => {
        // Isolate this local test from the shared IP-based signup throttle.
        await page.setExtraHTTPHeaders({ "x-real-ip": signupTestClientKey });
        await page.goto("/signup");
        await page.getByLabel("Email").fill(email);
        await page.getByLabel("Password").fill(PASSWORD);
        await page.getByRole("button", { name: "Create account" }).click();
        await page.waitForURL(/\/(home|onboarding)/, { timeout: 15_000 });
        expect(page.url()).toMatch(/\/(home|onboarding)/);
      },
      [
        () => deleteQAUserByEmail(email),
        () => clearLocalSignupRateLimit(signupTestClientKey),
      ],
    );
  });

  test("login with valid credentials redirects to home", async ({ page }) => {
    const email = UNIQUE_EMAIL();
    const userId = await createQAUser(email, PASSWORD);
    await runWithCleanup(
      async () => {
        await signInViaUI(page, email, PASSWORD);
        expect(page.url()).toMatch(/\/(home|onboarding)/);
      },
      [
        () => clearLocalLoginRateLimit(email),
        () => deleteQAUser(userId, email),
      ],
    );
  });

  test("login with wrong password shows the generic invalid-credentials message", async ({ page }) => {
    const email = UNIQUE_EMAIL();
    const userId = await createQAUser(email, PASSWORD);
    await runWithCleanup(
      async () => {
        await page.goto("/login");
        await page.getByLabel("Email").fill(email);
        await page.getByLabel("Password").fill("WrongPassword1!");
        await page.getByRole("button", { name: "Sign in" }).click();

        await expect(page.locator("form [role='alert']")).toHaveText(INVALID_CREDENTIALS_MESSAGE);
        await expect(page).toHaveURL(/\/login(?:\?.*)?$/);
      },
      [
        () => clearLocalLoginRateLimit(email),
        () => deleteQAUser(userId, email),
      ],
    );
  });

  test("login with an unknown email shows the same generic invalid-credentials message", async ({ page }) => {
    const email = UNIQUE_EMAIL();
    await runWithCleanup(
      async () => {
        await page.goto("/login");
        await page.getByLabel("Email").fill(email);
        await page.getByLabel("Password").fill(PASSWORD);
        await page.getByRole("button", { name: "Sign in" }).click();

        await expect(page.locator('form [role="alert"]')).toHaveText(INVALID_CREDENTIALS_MESSAGE);
        await expect(page).toHaveURL(/\/login(?:\?.*)?$/);
      },
      [() => clearLocalLoginRateLimit(email)],
    );
  });

  test("login rejects an empty email on the client without submitting", async ({ page }) => {
    await page.goto("/login");
    const serverActions = trackServerActions(page);
    try {
      await page.getByLabel("Password").fill(PASSWORD);
      await page.getByRole("button", { name: "Sign in" }).click();

      await expect(page.getByText("Enter a valid email address.", { exact: true })).toBeVisible();
      await expect(page.getByLabel("Email")).toHaveAttribute("aria-invalid", "true");
      await expect(page).toHaveURL(/\/login(?:\?.*)?$/);
      expect(serverActions.requests).toHaveLength(0);
    } finally {
      serverActions.stop();
    }
  });

  test("login rejects a malformed email on the client without submitting", async ({ page }) => {
    await page.goto("/login");
    const serverActions = trackServerActions(page);
    try {
      await page.getByLabel("Email").fill("not-an-email");
      await page.getByLabel("Password").fill(PASSWORD);
      await page.getByRole("button", { name: "Sign in" }).click();

      await expect(page.getByText("Enter a valid email address.", { exact: true })).toBeVisible();
      await expect(page.getByLabel("Email")).toHaveAttribute("aria-invalid", "true");
      await expect(page).toHaveURL(/\/login(?:\?.*)?$/);
      expect(serverActions.requests).toHaveLength(0);
    } finally {
      serverActions.stop();
    }
  });

  test("login rejects an empty password on the client without submitting", async ({ page }) => {
    await page.goto("/login");
    const serverActions = trackServerActions(page);
    try {
      await page.getByLabel("Email").fill(UNIQUE_EMAIL());
      await page.getByRole("button", { name: "Sign in" }).click();

      await expect(page.getByText("Enter your password.", { exact: true })).toBeVisible();
      await expect(page.getByLabel("Password")).toHaveAttribute("aria-invalid", "true");
      await expect(page).toHaveURL(/\/login(?:\?.*)?$/);
      expect(serverActions.requests).toHaveLength(0);
    } finally {
      serverActions.stop();
    }
  });

  test("login rate limit rejects a confirmed QA user without creating a session", async ({ page }) => {
    const email = UNIQUE_EMAIL();
    const userId = await createQAUser(email, PASSWORD);
    await runWithCleanup(
      async () => {
        await clearLocalLoginRateLimit(email);
        await exhaustLocalLoginRateLimit(email);
        await page.goto("/login");
        await page.getByLabel("Email").fill(email);
        await page.getByLabel("Password").fill(PASSWORD);
        await page.getByRole("button", { name: "Sign in" }).click();

        await expect(page.locator("form [role='alert']")).toHaveText(
          "Too many attempts. Try again in a few minutes.",
        );
        await expect(page).toHaveURL(/\/login(?:\?.*)?$/);
        await page.goto("/home");
        await page.waitForURL(/\/login(?:\?.*)?$/);
      },
      [
        () => clearLocalLoginRateLimit(email),
        () => deleteQAUser(userId, email),
      ],
    );
  });

  test("login displays a mapped OAuth error from the query parameter", async ({ page }) => {
    const mappedError = "Google sign-in didn't complete. Please try again.";
    await page.goto(`/login?error=${encodeURIComponent(mappedError)}`);

    await expect(page.locator('p[role="alert"]')).toHaveText(mappedError);
    await expect(page).toHaveURL(/\/login\?error=/);
  });

  test("login shows Google sign-in only when local Supabase reports it enabled", async ({ page }) => {
    const { googleSignInEnabled } = await getLocalAuthCapabilities();
    await page.goto("/login");

    await expect(page.getByRole("button", { name: "Continue with Google" })).toHaveCount(
      googleSignInEnabled ? 1 : 0,
    );
  });

  test("unconfirmed account cannot sign in when local Supabase requires confirmation", async ({ page }) => {
    const { emailConfirmationRequired } = await getLocalAuthCapabilities();
    test.skip(
      !emailConfirmationRequired,
      "Local Supabase auth.email.enable_confirmations is false, so rejection cannot be exercised.",
    );

    const email = UNIQUE_EMAIL();
    const userId = await createQAUser(email, PASSWORD, false);
    await runWithCleanup(
      async () => {
        await page.goto("/login");
        await page.getByLabel("Email").fill(email);
        await page.getByLabel("Password").fill(PASSWORD);
        await page.getByRole("button", { name: "Sign in" }).click();

        await expect(page.locator("form [role='alert']")).toHaveText(
          "Confirm your email before signing in — check your inbox for the verification link.",
        );
        await expect(page).toHaveURL(/\/login(?:\?.*)?$/);
      },
      [
        () => clearLocalLoginRateLimit(email),
        () => deleteQAUser(userId, email),
      ],
    );
  });

  test("successful login rejects an absolute external redirect target", async ({ page }) => {
    await expectUnsafeRedirectRejected(page, "https://evil.example/path");
  });

  test("successful login rejects a protocol-relative external redirect target", async ({ page }) => {
    await expectUnsafeRedirectRejected(page, "//evil.example/path");
  });

  test("successful login honors a safe internal redirect", async ({ page }) => {
    const email = UNIQUE_EMAIL();
    const userId = await createQAUser(email, PASSWORD);
    const redirectTarget = "/onboarding?source=login-e2e";
    await runWithCleanup(
      async () => {
        await page.goto(`/login?redirect=${encodeURIComponent(redirectTarget)}`);
        await page.getByLabel("Email").fill(email);
        await page.getByLabel("Password").fill(PASSWORD);
        await page.getByRole("button", { name: "Sign in" }).click();
        await page.waitForURL(
          (url) => url.pathname === "/onboarding" && url.searchParams.get("source") === "login-e2e",
          { timeout: 15_000 },
        );

        const url = new URL(page.url());
        expect(url.pathname + url.search).toBe(redirectTarget);
        expect(url.origin).toBe("http://localhost:3000");
      },
      [
        () => clearLocalLoginRateLimit(email),
        () => deleteQAUser(userId, email),
      ],
    );
  });

  test("authenticated user can log out and is redirected to /login", async ({ loggedInPage: page }) => {
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.waitForURL(/\/login/, { timeout: 10_000 });
    expect(page.url()).toContain("/login");
  });

  test("protected route /home redirects an unauthenticated user to /login", async ({ page }) => {
    await page.goto("/home");
    await page.waitForURL(/\/login/, { timeout: 10_000 });
    expect(page.url()).toContain("/login");
  });
});
