import { test as base, expect, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";

export const LOCAL_SUPABASE_URL = "http://127.0.0.1:54321";
// Local Supabase publishable key, used only for its public Auth settings endpoint.
export const LOCAL_ANON_KEY =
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
export async function createQAUser(
  email: string,
  password: string,
  emailConfirmed = true,
): Promise<string> {
  const admin = createLocalAdminClient();
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: emailConfirmed,
  });
  if (error) throw new Error(`createQAUser failed: ${error.message}`);
  return data.user.id;
}

function createLocalAdminClient() {
  return createClient(LOCAL_SUPABASE_URL, LOCAL_SERVICE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

/** Execute all teardown steps and keep both primary and cleanup errors visible. */
export async function runWithCleanup<T>(
  operation: () => Promise<T>,
  cleanupSteps: Array<() => Promise<void>>,
): Promise<T> {
  let result!: T;
  let operationError: unknown;
  let operationFailed = false;

  try {
    result = await operation();
  } catch (error) {
    operationFailed = true;
    operationError = error;
  }

  const cleanupErrors: unknown[] = [];
  for (const cleanup of cleanupSteps) {
    try {
      await cleanup();
    } catch (error) {
      cleanupErrors.push(error);
    }
  }

  if (operationFailed && cleanupErrors.length > 0) {
    throw new AggregateError(
      [operationError, ...cleanupErrors],
      "The test failed and one or more local QA cleanup steps also failed.",
    );
  }
  if (operationFailed) throw operationError;
  if (cleanupErrors.length === 1) throw cleanupErrors[0];
  if (cleanupErrors.length > 1) {
    throw new AggregateError(cleanupErrors, "Multiple local QA cleanup steps failed.");
  }
  return result;
}

/** Delete only a verified local E2E QA user and its known populated FK row. */
export async function deleteQAUser(userId: string, email: string): Promise<void> {
  const normalizedEmail = email.toLowerCase();
  if (!/^qa-[a-z]+-[a-z0-9-]+@spencare\.test$/.test(normalizedEmail)) {
    throw new Error("Refusing cleanup for an email outside the local E2E QA namespace.");
  }

  const admin = createLocalAdminClient();
  const { data, error } = await admin.auth.admin.getUserById(userId);
  if (error) throw new Error(`Could not verify local QA user before deletion: ${error.message}`);
  if (data.user.email?.toLowerCase() !== normalizedEmail) {
    throw new Error("Refusing local QA cleanup because the user ID and email do not match.");
  }

  const { error: settingsError } = await admin
    .from("security_settings")
    .delete()
    .eq("user_id", userId);
  if (settingsError) {
    throw new Error(`Could not remove local QA security settings: ${settingsError.message}`);
  }

  const { error: deletionError } = await admin.auth.admin.deleteUser(userId);
  if (deletionError) throw new Error(`deleteQAUser failed: ${deletionError.message}`);
}

/** Find a signup-created QA user using the Auth SDK's page/perPage API. */
export async function deleteQAUserByEmail(email: string): Promise<void> {
  const normalizedEmail = email.toLowerCase();
  if (!/^qa-[a-z]+-[a-z0-9-]+@spencare\.test$/.test(normalizedEmail)) {
    throw new Error("Refusing cleanup for an email outside the local E2E QA namespace.");
  }

  const admin = createLocalAdminClient();
  const perPage = 1000;
  for (let page = 1; ; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage });
    if (error) throw new Error(`Could not list local QA users for cleanup: ${error.message}`);

    const user = data.users.find((candidate) => candidate.email?.toLowerCase() === normalizedEmail);
    if (user) {
      await deleteQAUser(user.id, normalizedEmail);
      return;
    }
    if (data.users.length < perPage) return;
  }
}

/** Clear only this QA email's local login throttle bucket. */
export async function clearLocalLoginRateLimit(email: string): Promise<void> {
  const normalizedEmail = email.toLowerCase();
  if (!/^qa-(?:auth|smoke)-[a-z0-9-]+@spencare\.test$/.test(normalizedEmail)) {
    throw new Error("Refusing to clear a login bucket outside the local E2E QA namespace.");
  }

  const { error } = await createLocalAdminClient()
    .from("rate_limit_buckets")
    .delete()
    .eq("bucket_key", `login:${normalizedEmail}`);
  if (error) throw new Error(`Could not clear local login rate-limit test data: ${error.message}`);
}

/** Clear only the signup throttle bucket isolated to one local E2E run. */
export async function clearLocalSignupRateLimit(testClientKey: string): Promise<void> {
  if (!/^qa-e2e-[0-9a-f-]{36}$/.test(testClientKey)) {
    throw new Error("Refusing to clear a signup bucket outside the local E2E namespace.");
  }

  const { error } = await createLocalAdminClient()
    .from("rate_limit_buckets")
    .delete()
    .eq("bucket_key", `signup:${testClientKey}`);
  if (error) throw new Error(`Could not clear local signup rate-limit test data: ${error.message}`);
}

/** Seed only the exact QA user's login bucket to exercise the server throttle. */
export async function exhaustLocalLoginRateLimit(email: string): Promise<void> {
  const normalizedEmail = email.toLowerCase();
  if (!/^qa-(?:auth|smoke)-[a-z0-9-]+@spencare\.test$/.test(normalizedEmail)) {
    throw new Error("Refusing to seed a login bucket outside the local E2E QA namespace.");
  }

  const admin = createLocalAdminClient();
  const maxAttempts = 10;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const { data, error } = await admin.rpc("check_and_increment_rate_limit", {
      p_bucket_key: `login:${normalizedEmail}`,
      p_max_attempts: maxAttempts,
      p_window_seconds: 600,
    });
    if (error) throw new Error(`Could not seed local login rate limit: ${error.message}`);
    if (data !== true) {
      throw new Error("Local QA login bucket was exhausted before the test was seeded.");
    }
  }
}

/** Read only public Auth capabilities from the hardcoded loopback Supabase. */
export async function getLocalAuthCapabilities(): Promise<{
  emailConfirmationRequired: boolean;
  googleSignInEnabled: boolean;
}> {
  const response = await fetch(`${LOCAL_SUPABASE_URL}/auth/v1/settings`, {
    headers: { apikey: LOCAL_ANON_KEY },
  });
  if (!response.ok) {
    throw new Error(`Could not read local Supabase Auth settings (HTTP ${response.status}).`);
  }

  const settings: {
    mailer_autoconfirm?: unknown;
    external?: { google?: unknown };
  } = await response.json();

  return {
    emailConfirmationRequired: settings.mailer_autoconfirm === false,
    googleSignInEnabled: settings.external?.google === true,
  };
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
    // Playwright's `use` callback is a fixture API, not a React Hook.
    // eslint-disable-next-line react-hooks/rules-of-hooks
    await use(QA_EMAIL);
  },
  loggedInPage: async ({ page }, use) => {
    const userId = await createQAUser(QA_EMAIL, QA_PASSWORD);
    await runWithCleanup(
      async () => {
        await signInViaUI(page, QA_EMAIL, QA_PASSWORD);
        await use(page);
      },
      [
        () => clearLocalLoginRateLimit(QA_EMAIL),
        () => deleteQAUser(userId, QA_EMAIL),
      ],
    );
  },
});

export { expect };
