"use server";

import { revalidatePath } from "next/cache";
import QRCode from "qrcode";
import {
  confirmTotpEnrollment,
  disableTwoFactor,
  getProfile,
  getSecurityStatus,
  regenerateBackupCodes,
  removeAvatar,
  startTotpEnrollment,
  updateAvatar,
  updateProfile,
  updatePrivacyMode,
  createMcpSession,
  listMcpSessions,
  revokeMcpSession,
  listCategories,
  createCategory,
  updateCategory,
  deleteCategory,
  exportUserData,
  deleteAccount,
  disconnectGmail,
  getGmailConnection,
  grantSpensaAiConsent,
  revokeSpensaAiConsent,
  type AuthContext,
  type McpScope,
  type DeleteAccountInput,
  type UpdateCategoryInput,
  type DeleteCategoryInput,
  type GmailConnectionStatus,
} from "@spencare/domain-application";
import type { ProfileUpdateInput, UpdatePrivacyModeInput } from "@spencare/validation";
import { connectProvider, switchProvider, updateProviderKey, disconnectProvider, getProviderStatus } from "@spencare/ai";
import type { ConnectProviderInput, SwitchProviderInput, UpdateProviderKeyInput } from "@spencare/validation";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";
import { headers, cookies } from "next/headers";
import { APP_HOST, LEGACY_HOST } from "@/lib/hosts";

/** Every settings action resolves AuthContext from the verified session -- never a client-supplied user id (system model §22). */
async function requireAuthContext(): Promise<AuthContext> {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated.");
  return {
    userId: user.id,
    email: user.email ?? "",
    supabase,
    serviceRoleSupabase: createServiceRoleSupabaseClient(),
  };
}

export async function getProfileAction() {
  const ctx = await requireAuthContext();
  return getProfile(ctx);
}

export async function getSecurityStatusAction() {
  const ctx = await requireAuthContext();
  return getSecurityStatus(ctx);
}

export async function updateProfileAction(input: ProfileUpdateInput) {
  const ctx = await requireAuthContext();
  const result = await updateProfile.execute(ctx, input);
  if (result.ok) revalidatePath("/settings/profile");
  return result;
}

/**
 * Phase 32 -- the single entry point every Privacy Mode control calls
 * (nav rail toggle, Settings > Privacy). `revalidatePath("/", "layout")`
 * invalidates the ROOT layout and everything under it -- deliberate,
 * since privacy_mode_enabled is read by ~10 different routes (Home, Cash
 * Flow and its 4 sub-routes, Goals, Accounts, ...) and hand-listing every
 * one here would silently rot the day a new masked page is added. This
 * is the one action in the product that intentionally invalidates
 * everything, because Privacy Mode is the one setting that legitimately
 * affects everything.
 */
export async function updatePrivacyModeAction(input: UpdatePrivacyModeInput) {
  const ctx = await requireAuthContext();
  const result = await updatePrivacyMode.execute(ctx, input);
  if (result.ok) revalidatePath("/", "layout");
  return result;
}

export async function updateAvatarAction(formData: FormData) {
  const ctx = await requireAuthContext();
  const file = formData.get("avatar");
  if (!(file instanceof File)) {
    return { ok: false as const, error: { code: "no_file", message: "Choose an image first." } };
  }
  const fileBytes = new Uint8Array(await file.arrayBuffer());
  const result = await updateAvatar.execute(ctx, {
    fileBytes,
    declaredMimeType: file.type,
  });
  if (result.ok) revalidatePath("/settings/profile");
  return result;
}

export async function removeAvatarAction() {
  const ctx = await requireAuthContext();
  const result = await removeAvatar.execute(ctx, {});
  if (result.ok) revalidatePath("/settings/profile");
  return result;
}

export async function startTotpEnrollmentAction() {
  const ctx = await requireAuthContext();
  const result = await startTotpEnrollment.execute(ctx, {});
  if (!result.ok) return result;
  const qrCodeDataUrl = await QRCode.toDataURL(result.value.otpAuthUri, { margin: 1, width: 220 });
  return { ok: true as const, value: { ...result.value, qrCodeDataUrl } };
}

export async function confirmTotpEnrollmentAction(code: string) {
  const ctx = await requireAuthContext();
  const result = await confirmTotpEnrollment.execute(ctx, { code });
  if (result.ok) revalidatePath("/settings/security");
  return result;
}

export async function disableTwoFactorAction(code: string) {
  const ctx = await requireAuthContext();
  const result = await disableTwoFactor.execute(ctx, { code });
  if (result.ok) revalidatePath("/settings/security");
  return result;
}

export async function regenerateBackupCodesAction(code: string) {
  const ctx = await requireAuthContext();
  return regenerateBackupCodes.execute(ctx, { code });
}

/**
 * BYO AI provider settings (Phase 17). Every action here resolves
 * AuthContext from the verified session exactly like every action above
 * -- no client-supplied user id, no exception for credential-bearing
 * inputs. The plaintext API key passed into `connectProviderAction`/
 * `switchProviderAction`/`updateProviderKeyAction` is used once, server-
 * side, to validate-then-encrypt-then-store; none of these actions ever
 * return it (or the encrypted form) back to the caller -- only the safe
 * `AiProviderStatus` shape (provider, keyLastFour, isActive,
 * lastValidatedAt, lastValidationError).
 */
export async function getProviderStatusAction() {
  const ctx = await requireAuthContext();
  return getProviderStatus(ctx);
}

export async function connectProviderAction(input: ConnectProviderInput) {
  const ctx = await requireAuthContext();
  const result = await connectProvider(ctx, input);
  if (result.ok) revalidatePath("/settings/ai");
  return result;
}

export async function switchProviderAction(input: SwitchProviderInput) {
  const ctx = await requireAuthContext();
  const result = await switchProvider(ctx, input);
  if (result.ok) revalidatePath("/settings/ai");
  return result;
}

export async function updateProviderKeyAction(input: UpdateProviderKeyInput) {
  const ctx = await requireAuthContext();
  const result = await updateProviderKey(ctx, input);
  if (result.ok) revalidatePath("/settings/ai");
  return result;
}

export async function disconnectProviderAction() {
  const ctx = await requireAuthContext();
  await disconnectProvider(ctx);
  revalidatePath("/settings/ai");
  revalidatePath("/spensa");
}

/**
 * MCP session management (Phase 18). `createMcpSessionAction` is the ONLY
 * place a plaintext MCP token ever exists outside the user's own copy of
 * it -- it crosses the Server Action boundary exactly once, in the
 * response to this one call, and is never returned by
 * `listMcpSessionsAction` or persisted anywhere in plaintext.
 */
export async function createMcpSessionAction(input: { clientName: string; scopes: McpScope[] }) {
  const ctx = await requireAuthContext();
  const result = await createMcpSession(ctx, input);
  revalidatePath("/settings/mcp");
  return result;
}

export async function listMcpSessionsAction() {
  const ctx = await requireAuthContext();
  return listMcpSessions(ctx);
}

export async function revokeMcpSessionAction(sessionId: string) {
  const ctx = await requireAuthContext();
  await revokeMcpSession(ctx, sessionId);
  revalidatePath("/settings/mcp");
}

/**
 * Data & Backup (Phase 20, SP-317/SP-319/SP-320). `exportUserDataAction`
 * returns the bundle directly to the browser for an immediate download --
 * a deliberate, disclosed deviation from SP-320's "email in 5-6 days"
 * async design (see exportData.ts's own doc comment for why: no
 * background-job/email-attachment infrastructure exists anywhere in this
 * deployment, and fabricating that promise would violate the same
 * "never claim infrastructure that doesn't exist" rule used throughout
 * this application).
 *
 * `deleteAccountAction` signs the browser out immediately after a
 * successful deletion -- the `auth.users` row is gone, so any lingering
 * session cookie is already orphaned; `signOut()` clears it cleanly
 * rather than leaving the client to discover this on its next request.
 */
export async function exportUserDataAction() {
  const ctx = await requireAuthContext();
  return exportUserData(ctx);
}

export async function deleteAccountAction(input: DeleteAccountInput) {
  const supabase = await createServerSupabaseClient();
  const ctx = await requireAuthContext();
  const result = await deleteAccount.execute(ctx, input);
  if (result.ok) {
    await supabase.auth.signOut();
  }
  return result;
}

// ── Category management ────────────────────────────────────────────────────

export async function listCategoriesAction() {
  const ctx = await requireAuthContext();
  return listCategories(ctx);
}

export async function createCategoryAction(input: { name: string; icon: string | null }) {
  const ctx = await requireAuthContext();
  const result = await createCategory.execute(ctx, input);
  if (result.ok) revalidatePath("/settings/categories");
  return result;
}

export async function updateCategoryAction(input: UpdateCategoryInput) {
  const ctx = await requireAuthContext();
  const result = await updateCategory.execute(ctx, input);
  if (result.ok) revalidatePath("/settings/categories");
  return result;
}

export async function deleteCategoryAction(input: DeleteCategoryInput) {
  const ctx = await requireAuthContext();
  const result = await deleteCategory.execute(ctx, input);
  if (result.ok) revalidatePath("/settings/categories");
  return result;
}

// ============================================================
// Gmail connection actions
// ============================================================

const GMAIL_STATE_COOKIE = "spenmate_gmail_oauth_state";
const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GMAIL_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "openid",
  "email",
].join(" ");

/** Maps the current request's host to the registered OAuth redirect URI. */
function selectGmailRedirectUri(host: string | null): string {
  const h = (host ?? "").split(":")[0]?.toLowerCase() ?? "";
  if (h === APP_HOST) return `https://${APP_HOST}/auth/gmail/callback`;
  if (h === LEGACY_HOST) return `https://${LEGACY_HOST}/auth/gmail/callback`;
  if (h === "localhost" || h === "127.0.0.1") return `http://localhost:3000/auth/gmail/callback`;
  // Preview deployments fall back to the registered legacy URI.
  return `https://${LEGACY_HOST}/auth/gmail/callback`;
}

/**
 * Initiates the Gmail OAuth flow:
 * 1. Verifies the authenticated user.
 * 2. Generates a cryptographically random CSRF state token.
 * 3. Writes an HttpOnly state cookie containing the state + redirectUri.
 * 4. Returns the Google authorization URL.
 *
 * Gated by GMAIL_CONNECT_ENABLED=true (server-only env var) AND the same
 * production environment check used by testSyncGmailAction. Both gates must
 * pass to prevent production users from initiating OAuth while Google
 * restricted-scope (gmail.readonly) verification is pending.
 */
export async function beginGmailConnectAction(): Promise<{ authUrl: string }> {
  if (isProductionEnvironment()) {
    throw new Error("Gmail connection is not available in production.");
  }
  if (process.env.GMAIL_CONNECT_ENABLED !== "true") {
    throw new Error("Gmail connection is not enabled in this environment.");
  }
  // Verify user is authenticated before generating any OAuth state.
  await requireAuthContext();

  const { randomBytes } = await import("node:crypto");
  const state = randomBytes(32).toString("hex");

  const headersList = await headers();
  const host = headersList.get("host");
  const redirectUri = selectGmailRedirectUri(host);

  const clientId = process.env.GMAIL_OAUTH_CLIENT_ID;
  if (!clientId) throw new Error("GMAIL_OAUTH_CLIENT_ID is not configured.");

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: GMAIL_SCOPES,
    access_type: "offline",
    prompt: "consent",
    state,
  });
  const authUrl = `${GOOGLE_AUTH_URL}?${params.toString()}`;

  const jar = await cookies();
  jar.set(GMAIL_STATE_COOKIE, JSON.stringify({ state, redirectUri }), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 600,
    path: "/auth/gmail",
  });

  return { authUrl };
}

export async function getGmailConnectionStatusAction(): Promise<GmailConnectionStatus | null> {
  const ctx = await requireAuthContext();
  return getGmailConnection(ctx.supabase, ctx.userId);
}

export async function disconnectGmailAction(): Promise<{ googleRevocationSucceeded: boolean; candidatesPurged: number }> {
  const ctx = await requireAuthContext();
  const result = await disconnectGmail(ctx);
  revalidatePath("/settings/integrations");
  return result;
}

export interface TestSyncGmailResult {
  status: string;
  messagesScanned: number;
  candidatesFound: number;
  messagesQuarantined: number;
  newHistoryId: string | null;
  error?: string;
}

/**
 * Returns true when the runtime environment is a production deployment.
 *
 * Uses VERCEL_ENV as the primary discriminator (set by Vercel on every
 * deployment). Falls back to NODE_ENV=production when VERCEL_ENV is absent
 * (non-Vercel production hosting).
 *
 * Vercel preview deployments (VERCEL_ENV=preview) are intentionally NOT
 * treated as production so staging tests remain possible.
 */
function isProductionEnvironment(): boolean {
  const vercelEnv = process.env.VERCEL_ENV;
  if (vercelEnv !== undefined) return vercelEnv === "production";
  return process.env.NODE_ENV === "production";
}

/**
 * Manual test-only Gmail sync trigger.
 *
 * Explicitly denied in production (VERCEL_ENV=production or non-Vercel
 * NODE_ENV=production) even when GMAIL_SYNC_TEST_ENABLED=true is set,
 * to prevent accidental activation before restricted-scope verification.
 *
 * Also gated behind GMAIL_SYNC_TEST_ENABLED=true (server-only env var).
 * Returns safe status info only — no tokens, no message content.
 */
export async function testSyncGmailAction(): Promise<TestSyncGmailResult> {
  // Production-deny: explicit first gate regardless of feature flag.
  if (isProductionEnvironment()) {
    return {
      status: "disabled",
      messagesScanned: 0,
      candidatesFound: 0,
      messagesQuarantined: 0,
      newHistoryId: null,
      error: "Gmail test sync is not available in production.",
    };
  }

  if (process.env.GMAIL_SYNC_TEST_ENABLED !== "true") {
    return {
      status: "disabled",
      messagesScanned: 0,
      candidatesFound: 0,
      messagesQuarantined: 0,
      newHistoryId: null,
      error: "Gmail test sync is not enabled.",
    };
  }

  const { syncGmailMessages } = await import("@spencare/domain-application");
  const ctx = await requireAuthContext();
  const result = await syncGmailMessages(ctx);

  return {
    status: result.status,
    messagesScanned: result.messagesScanned,
    candidatesFound: result.candidatesFound,
    messagesQuarantined: result.messagesQuarantined,
    newHistoryId: result.newHistoryId,
    ...(result.error ? { error: result.error } : {}),
  };
}
export async function grantSpensaAiConsentAction() {
  const ctx = await requireAuthContext();
  await grantSpensaAiConsent(ctx);
  revalidatePath("/settings/ai");
}

export async function revokeSpensaAiConsentAction() {
  const ctx = await requireAuthContext();
  await revokeSpensaAiConsent(ctx);
  revalidatePath("/settings/ai");
}
