"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { Mail, CheckCircle2, AlertTriangle, Loader2, XCircle } from "lucide-react";
import type { GmailConnectionStatus } from "@spencare/domain-application";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ConfirmDialog } from "@/components/spencare/confirm-dialog";
import { toastConfirmed, toastError, toastWarning } from "@/lib/toast";
import { beginGmailConnectAction, disconnectGmailAction, testSyncGmailAction } from "../actions";

export interface GmailManagerProps {
  initialConnection: GmailConnectionStatus | null;
  /** ?gmailConnected=1 — just returned from OAuth callback. */
  justConnected?: boolean;
  /** ?gmailError=xxx — OAuth callback returned an error. */
  connectError?: string | null;
  /** True when GMAIL_SYNC_TEST_ENABLED=true on the server. Never NEXT_PUBLIC_. */
  syncTestEnabled?: boolean;
}

function humaniseError(code: string): string {
  const map: Record<string, string> = {
    session_expired: "The sign-in session expired. Please try again.",
    state_mismatch: "The request could not be verified. Please try again.",
    access_denied: "Gmail access was denied. You can connect again any time.",
    oauth_error: "Google returned an error. Please try again.",
    missing_code: "The authorisation code was missing. Please try again.",
    code_expired: "The authorisation code expired. Please try again.",
    token_exchange_failed: "Could not complete the Google sign-in. Please try again.",
    no_refresh_token:
      "Google did not issue a refresh token. Please revoke Spenmate's access in your Google Account settings and try connecting again.",
    gmail_scope_missing:
      "Gmail read-only access was not granted. Please connect again and allow Gmail access.",
    identity_verification_failed: "Could not verify your Google account. Please try again.",
    storage_failed: "The connection could not be saved. Please try again.",
    configuration_error: "Spenmate is not configured for Gmail. Contact support.",
  };
  return map[code] ?? "An unexpected error occurred. Please try again.";
}

function StatusBadge({ connection }: { connection: GmailConnectionStatus | null }) {
  if (!connection) {
    return <Badge variant="outline">Not connected</Badge>;
  }
  if (!connection.isActive) {
    return (
      <Badge variant="outline" className="text-muted-foreground">
        Disconnected
      </Badge>
    );
  }
  if (connection.syncStatus === "error") {
    return <Badge variant="destructive">Connection error</Badge>;
  }
  return (
    <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/15">
      Connected
    </Badge>
  );
}

/**
 * <GmailManager> — Gmail integration lifecycle UI.
 *
 * States: not-connected, connected, connecting, error, disconnecting, disconnected.
 * Uses the same card/confirm pattern as <McpSessionManager> and <AiProviderManager>.
 */
export function GmailManager({ initialConnection, justConnected, connectError, syncTestEnabled }: GmailManagerProps) {
  const [connection, setConnection] = useState<GmailConnectionStatus | null>(initialConnection);
  const [confirmDisconnectOpen, setConfirmDisconnectOpen] = useState(false);
  const [connecting, startConnect] = useTransition();
  const [disconnecting, startDisconnect] = useTransition();
  const [syncing, startSync] = useTransition();

  // Show a success toast when the page loads after a successful OAuth return.
  useEffect(() => {
    if (justConnected) {
      toastConfirmed("Gmail connected. Email sync and financial-alert processing will be available in an upcoming update.");
    }
  }, [justConnected]);

  // Show an error toast when the OAuth flow returned an error code.
  useEffect(() => {
    if (connectError) {
      toastError(humaniseError(connectError));
    }
  }, [connectError]);

  function handleConnect() {
    startConnect(async () => {
      try {
        const { authUrl } = await beginGmailConnectAction();
        window.location.href = authUrl;
      } catch {
        toastError("Could not start Gmail connection. Please try again.");
      }
    });
  }

  function handleDisconnect() {
    startDisconnect(async () => {
      setConfirmDisconnectOpen(false);
      try {
        const result = await disconnectGmailAction();
        setConnection(null);
        if (!result.googleRevocationSucceeded) {
          toastWarning(
            "Gmail disconnected locally. If you want to fully revoke access, visit your Google Account security settings.",
          );
        } else {
          toastConfirmed("Gmail disconnected.");
        }
      } catch {
        toastError("Could not disconnect Gmail. Please try again.");
      }
    });
  }

  function handleTestSync() {
    startSync(async () => {
      try {
        const result = await testSyncGmailAction();
        if (result.status === "disabled") {
          toastError("Test sync is not enabled in this environment.");
        } else if (result.status === "error" || result.status === "auth_error") {
          toastError(result.error ?? "Sync failed. Check your Gmail connection.");
        } else if (result.status === "skipped_no_connection") {
          toastWarning("No active Gmail connection found.");
        } else if (result.status === "skipped_concurrent") {
          toastWarning("A sync is already in progress.");
        } else {
          toastConfirmed(
            `Sync ${result.status}: ${result.messagesScanned} messages scanned, ${result.candidatesFound} new candidates.`,
          );
        }
      } catch {
        toastError("Test sync failed. Please try again.");
      }
    });
  }

  const isActive = connection?.isActive ?? false;

  return (
    <div className="space-y-5">
      {/* Header row */}
      <div className="flex items-start gap-4">
        <div
          className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border bg-card"
          aria-hidden="true"
        >
          <Mail className="size-5 text-foreground" />
        </div>

        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-foreground">Gmail</h2>
            <StatusBadge connection={connection} />
          </div>
          <p className="text-sm text-muted-foreground">
            Connect a Google account to prepare Spenmate for bank and card alert review.
          </p>
        </div>
      </div>

      {/* Connected details */}
      {connection && connection.isActive && (
        <div
          className="rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm"
          role="status"
          aria-label="Gmail connection details"
        >
          <div className="flex items-center gap-2 text-foreground">
            <CheckCircle2 className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
            <span className="font-medium" data-clarity-mask="true">
              {connection.googleEmail}
            </span>
          </div>
          {connection.lastSyncAt && (
            <p className="mt-1 pl-6 text-muted-foreground">
              Last synced{" "}
              {new Date(connection.lastSyncAt).toLocaleString("en-IN", {
                dateStyle: "medium",
                timeStyle: "short",
              })}
            </p>
          )}
          {connection.syncStatus === "error" && connection.lastSyncError && (
            <p className="mt-1 flex items-center gap-1.5 pl-6 text-destructive">
              <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
              {connection.lastSyncError}
            </p>
          )}
        </div>
      )}

      {/* Disconnected row */}
      {connection && !connection.isActive && (
        <div
          className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground"
          role="status"
        >
          <XCircle className="size-4 shrink-0" aria-hidden="true" />
          Disconnected on{" "}
          {connection.revokedAt
            ? new Date(connection.revokedAt).toLocaleDateString("en-IN", { dateStyle: "medium" })
            : "unknown date"}
          . You can reconnect any time.
        </div>
      )}

      {/* Permissions explanation */}
      <div className="rounded-lg border border-border bg-card px-4 py-4 text-sm">
        <p className="mb-2 font-medium text-foreground">What this connection does</p>
        <ul className="space-y-1.5 text-muted-foreground" aria-label="Permission details">
          <li className="flex items-start gap-2">
            {isActive ? (
              <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
            ) : (
              <XCircle className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/60" aria-hidden="true" />
            )}
            {isActive
              ? "Read-only Gmail access granted (gmail.readonly)."
              : "Read-only Gmail access (gmail.readonly) will be requested when you connect."}
          </li>
          <li className="flex items-start gap-2">
            <XCircle className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/60" aria-hidden="true" />
            Email sync is not yet active in this release. Spenmate does not read your Gmail messages.
          </li>
          <li className="flex items-start gap-2">
            <XCircle className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/60" aria-hidden="true" />
            Cannot send, delete, or modify any email.
          </li>
          <li className="flex items-start gap-2">
            <XCircle className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/60" aria-hidden="true" />
            Does not store raw email content or attachments.
          </li>
        </ul>
        <p className="mt-3 text-muted-foreground">
          When email sync launches, Spenmate will identify bank and card alert emails and suggest transactions for your
          review. You confirm everything before it enters your records. Disconnect at any time from this page.
        </p>
        <p className="mt-3 text-muted-foreground">
          Spenmate does not send Gmail data to AI providers. Connecting stores an encrypted Gmail refresh token and
          connection metadata. Read the{" "}
          <Link href="/privacy" className="underline underline-offset-2 hover:text-foreground">
            Privacy Policy
          </Link>{" "}
          for how Gmail data is handled.
        </p>
      </div>

      {/* Action row */}
      <div className="flex flex-wrap items-center gap-3">
        {!isActive && (
          <Button
            onClick={handleConnect}
            disabled={connecting || disconnecting}
          >
            {connecting ? (
              <>
                <Loader2 className="mr-2 size-4 animate-spin" aria-hidden="true" />
                Redirecting to Google…
              </>
            ) : (
              "Connect Gmail"
            )}
          </Button>
        )}

        {isActive && (
          <Button
            variant="outline"
            onClick={() => setConfirmDisconnectOpen(true)}
            disabled={connecting || disconnecting || syncing}
          >
            {disconnecting ? (
              <>
                <Loader2 className="mr-2 size-4 animate-spin" aria-hidden="true" />
                Disconnecting…
              </>
            ) : (
              "Disconnect"
            )}
          </Button>
        )}

        {isActive && syncTestEnabled && (
          <Button
            variant="outline"
            onClick={handleTestSync}
            disabled={syncing || disconnecting}
            aria-label="Run a manual test Gmail sync"
          >
            {syncing ? (
              <>
                <Loader2 className="mr-2 size-4 animate-spin" aria-hidden="true" />
                Syncing…
              </>
            ) : (
              "Test sync"
            )}
          </Button>
        )}
      </div>

      <ConfirmDialog
        open={confirmDisconnectOpen}
        onOpenChange={setConfirmDisconnectOpen}
        title="Disconnect Gmail?"
        description="Your Gmail OAuth connection will be removed from Spenmate."
        consequences={[
          "Spenmate will attempt to revoke OAuth access at Google (best-effort).",
          "Your stored Gmail credentials are cleared from our database immediately.",
          "You can reconnect Gmail at any time.",
        ]}
        confirmLabel="Disconnect Gmail"
        cancelLabel="Keep connected"
        onConfirm={handleDisconnect}
        confirmDisabled={disconnecting}
      />
    </div>
  );
}
