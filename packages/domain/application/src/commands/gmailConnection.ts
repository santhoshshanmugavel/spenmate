import {
  encryptSecret,
  decryptSecret,
  upsertGmailConnection,
  getGmailEncryptedToken,
  disconnectGmailConnection,
  purgePendingGmailCandidates,
  type GmailConnectionStatus,
} from "@spencare/domain-infra";
import type { AuthContext } from "../types.js";

const GOOGLE_REVOCATION_ENDPOINT = "https://oauth2.googleapis.com/revoke";

/** The one scope Gmail ingestion cannot work without. */
export const GMAIL_READONLY_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";

/** Splits Google's space-delimited `scope` token response into individual scopes. */
export function parseGrantedGmailScopes(scope: string | null | undefined): string[] {
  return (scope ?? "").split(/\s+/).filter(Boolean);
}

/** True only when Google actually granted gmail.readonly (granular consent may omit it). */
export function hasGmailReadonlyScope(scope: string | null | undefined): boolean {
  return parseGrantedGmailScopes(scope).includes(GMAIL_READONLY_SCOPE);
}

export interface ConnectGmailInput {
  /** Google account email address, validated from the userinfo endpoint. */
  googleEmail: string;
  /** Raw (plaintext) refresh token returned by Google's token endpoint. */
  refreshToken: string;
  /** Scopes Google actually granted, from the token response's `scope` field. */
  grantedScopes: string[];
}

export interface ConnectGmailOutput {
  connection: GmailConnectionStatus;
}

/**
 * Encrypts the Google refresh token and upserts the gmail_connections row.
 * Called from the OAuth callback route after successful code exchange.
 */
export async function connectGmail(
  ctx: AuthContext,
  input: ConnectGmailInput,
): Promise<ConnectGmailOutput> {
  const keyHex = process.env.GMAIL_TOKEN_ENCRYPTION_KEY;
  if (!keyHex) throw new Error("GMAIL_TOKEN_ENCRYPTION_KEY is not configured.");
  if (!input.grantedScopes.includes(GMAIL_READONLY_SCOPE)) {
    throw new Error("Gmail read-only scope was not granted.");
  }

  const encryptedToken = encryptSecret(input.refreshToken, keyHex);

  const connection = await upsertGmailConnection(ctx.serviceRoleSupabase, ctx.userId, {
    googleEmail: input.googleEmail,
    encryptedRefreshToken: encryptedToken,
    scopes: input.grantedScopes,
  });

  return { connection };
}

export interface DisconnectGmailOutput {
  /** True when Google's revocation endpoint confirmed revocation. */
  googleRevocationSucceeded: boolean;
  /** Number of pending candidates purged. */
  candidatesPurged: number;
}

/**
 * Full Gmail disconnect lifecycle:
 *
 * 1. Retrieves and decrypts the refresh token server-side.
 * 2. Calls Google's revocation endpoint (best-effort).
 * 3. NULLs the local credential and sets revoked_at regardless of step 2.
 * 4. Purges pending (unreviewed) candidates.
 *
 * Local disconnection is always protective: a Google revocation failure does
 * NOT leave usable credentials in Spenmate's database. The caller MUST treat
 * the two outcomes as distinct: googleRevocationSucceeded=false means the
 * token may still be usable at Google's side until it expires or the user
 * revokes it manually from their Google Account.
 */
export async function disconnectGmail(ctx: AuthContext): Promise<DisconnectGmailOutput> {
  const keyHex = process.env.GMAIL_TOKEN_ENCRYPTION_KEY;
  if (!keyHex) throw new Error("GMAIL_TOKEN_ENCRYPTION_KEY is not configured.");

  // 1. Retrieve encrypted token (service-role).
  const encryptedToken = await getGmailEncryptedToken(ctx.serviceRoleSupabase, ctx.userId);

  // 2. Attempt Google-side revocation.
  let googleRevocationSucceeded = false;
  if (encryptedToken) {
    try {
      const plaintext = decryptSecret(encryptedToken, keyHex);
      googleRevocationSucceeded = await revokeGoogleToken(plaintext);
    } catch (err) {
      // Decryption failure or malformed ciphertext — still proceed with
      // local disconnection. Log the class of error, never the token value.
      console.warn(
        "[gmailConnection] token decryption failed before revocation:",
        err instanceof Error ? err.message : "unknown error",
      );
    }
  }

  // 3. NULL the credential and set revoked_at (always, even if step 2 failed).
  await disconnectGmailConnection(ctx.serviceRoleSupabase, ctx.userId);

  // 4. Purge unreviewed candidates.
  const candidatesPurged = await purgePendingGmailCandidates(ctx.serviceRoleSupabase, ctx.userId);

  return { googleRevocationSucceeded, candidatesPurged };
}

/**
 * Calls Google's token revocation endpoint. Returns true on HTTP 200.
 * Handles all failure cases explicitly without throwing — the caller
 * always continues with local disconnection regardless of this result.
 *
 * Failure reasons include: network error, provider outage, already-revoked
 * token, expired token, invalid token, unexpected response status.
 */
async function revokeGoogleToken(refreshToken: string): Promise<boolean> {
  try {
    const response = await fetch(GOOGLE_REVOCATION_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: refreshToken }).toString(),
      signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) return true;
    // 400 "token_revoked" or "invalid_token" — the token is already invalid.
    // Treat as a successful revocation from a security perspective.
    if (response.status === 400) {
      const body = await response.json().catch(() => ({})) as Record<string, unknown>;
      const errorCode = body?.error as string | undefined;
      if (errorCode === "token_revoked" || errorCode === "invalid_token") return true;
    }
    console.warn(`[gmailConnection] Google revocation returned HTTP ${response.status}`);
    return false;
  } catch (err) {
    console.warn(
      "[gmailConnection] Google revocation network error:",
      err instanceof Error ? err.message : "unknown error",
    );
    return false;
  }
}
