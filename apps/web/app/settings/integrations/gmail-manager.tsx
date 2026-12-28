"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { Mail, CheckCircle2, AlertTriangle, Loader2, XCircle, Info } from "lucide-react";
import type { GmailConnectionStatus } from "@spencare/domain-application";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ConfirmDialog } from "@/components/spencare/confirm-dialog";
import { toastConfirmed, toastError, toastWarning } from "@/lib/toast";
import { beginGmailConnectAction, disconnectGmailAction, testSyncGmailAction } from "../actions";

export interface GmailManagerProps {
  initialConnection: GmailConnectionStatus | null;
  /** ?gmailConnected=1 — just returned from OAuth callback. */
  justConnected?: boolean;
  /** ?gmailError=xxx — OAuth callback returned an error. */
  connectError?: string | null;
  /**
   * True when GMAIL_CONNECT_ENABLED=true on the server AND the environment is
   * not production. Controls whether the Connect Gmail flow is available.
   * Never NEXT_PUBLIC_.
   */
  gmailConnectEnabled?: boolean;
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
 * Pre-connect disclosure dialog.
 *
 * Presents the full access disclosure before the user is redirected to Google
 * OAuth. The user must explicitly press "I understand, connect Gmail" to
 * proceed. Closing or cancelling the dialog takes no action.
 *
 * Radix Dialog handles focus trapping and aria-modal automatically.
 * Initial focus goes to the Cancel button (safe-first focus convention,
 * matching ConfirmDialog).
 */
function GmailConnectDisclosure({
  open,
  onOpenChange,
  onConfirm,
  connecting,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  connecting: boolean;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[85vh] max-w-lg overflow-y-auto"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          cancelRef.current?.focus();
        }}
        aria-describedby="gmail-disclosure-description"
      >
        <DialogHeader>
          <DialogTitle>Connect Gmail — read-only access</DialogTitle>
          <DialogDescription id="gmail-disclosure-description">
            Review what Spenmate will access and store before authorising your Google account.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5 py-1 text-sm">
          {/* Scopes */}
          <section aria-labelledby="disclosure-scopes-heading">
            <p id="disclosure-scopes-heading" className="mb-2 font-medium text-foreground">
              Permissions requested
            </p>
            <ul className="space-y-1.5 text-muted-foreground" aria-label="OAuth scopes">
              <li className="flex items-start gap-2">
                <Info className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/60" aria-hidden="true" />
                <span>
                  <code className="text-foreground">gmail.readonly</code> — read-only access to
                  your Gmail messages
                </span>
              </li>
              <li className="flex items-start gap-2">
                <Info className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/60" aria-hidden="true" />
                <span>
                  <code className="text-foreground">openid</code> and{" "}
                  <code className="text-foreground">email</code> — to identify the connected
                  Google account
                </span>
              </li>
              <li className="flex items-start gap-2">
                <XCircle className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/60" aria-hidden="true" />
                Spenmate cannot send, modify, or delete any email.
              </li>
            </ul>
          </section>

          {/* How email is processed */}
          <section aria-labelledby="disclosure-processing-heading">
            <p id="disclosure-processing-heading" className="mb-2 font-medium text-foreground">
              How your email is processed
            </p>
            <p className="text-muted-foreground">
              When email sync is enabled, message metadata (sender, subject, date) is examined
              first. For messages that match a supported bank or card alert pattern, the
              message body text is then fetched to extract transaction details. Attachments
              are never fetched.
            </p>
            <p className="mt-2 text-muted-foreground">
              The raw email body and attachments are not stored. Extracted financial details form
              a reviewable candidate in your review queue — you confirm everything before it
              enters your records.
            </p>
          </section>

          {/* What is stored */}
          <section aria-labelledby="disclosure-stored-heading">
            <p id="disclosure-stored-heading" className="mb-2 font-medium text-foreground">
              What is stored
            </p>
            <ul className="space-y-1.5 text-muted-foreground" aria-label="Stored data">
              <li className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                Your connected Google account email address and OAuth connection metadata
              </li>
              <li className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                An encrypted OAuth refresh token (AES-256-GCM, server-side only — never
                accessible to your browser)
              </li>
              <li className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                For matched alerts: sender domain, received date, extracted amount and date,
                merchant name, Gmail message ID, other fields stated in the alert (for example
                last four digits, balance, or available credit), extraction confidence and
                diagnostics
              </li>
              <li className="flex items-start gap-2">
                <XCircle className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/60" aria-hidden="true" />
                Raw email subjects, body text, and attachments are not stored.
              </li>
            </ul>
          </section>

          {/* AI and Spensa */}
          <section aria-labelledby="disclosure-ai-heading">
            <p id="disclosure-ai-heading" className="mb-2 font-medium text-foreground">
              Gmail data and AI
            </p>
            <p className="text-muted-foreground">
              Your Gmail messages are never sent to an AI provider, and Spensa never sees
              individual Gmail-derived transaction records. If you choose, you can give
              separate, explicit consent in Settings &rarr; AI for Spensa to include aggregate
              financial figures that may reflect Gmail-imported transactions in the context
              sent to your configured AI provider. Connecting Gmail does not give that
              consent.
            </p>
          </section>

          {/* Your control */}
          <section aria-labelledby="disclosure-control-heading">
            <p id="disclosure-control-heading" className="mb-2 font-medium text-foreground">
              Your control
            </p>
            <p className="text-muted-foreground">
              Connecting Gmail is optional. You can disconnect at any time from this page.
              Disconnecting removes your stored credentials immediately and deletes any
              unreviewed candidates. Reviewed candidates linked to confirmed transactions
              are retained for your records, and your Gmail connection record is retained for
              audit unless you request its deletion.
            </p>
            <p className="mt-2 text-muted-foreground">
              Read the{" "}
              <Link
                href="/privacy"
                className="underline underline-offset-2 hover:text-foreground"
                target="_blank"
                rel="noopener noreferrer"
              >
                Privacy Policy
              </Link>{" "}
              for full details on how Gmail data is handled.
            </p>
          </section>
        </div>

        <DialogFooter className="flex-col-reverse gap-2 sm:flex-row">
          <Button
            ref={cancelRef}
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={connecting}
          >
            Cancel
          </Button>
          <Button onClick={onConfirm} disabled={connecting}>
            {connecting ? (
              <>
                <Loader2 className="mr-2 size-4 animate-spin" aria-hidden="true" />
                Redirecting to Google…
              </>
            ) : (
              "I understand, connect Gmail"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * <GmailManager> — Gmail integration lifecycle UI.
 *
 * States: not-connected (available), not-connected (unavailable), connected,
 * connecting, error, disconnecting, disconnected.
 * Uses the same card/confirm pattern as <McpSessionManager> and <AiProviderManager>.
 */
export function GmailManager({
  initialConnection,
  justConnected,
  connectError,
  gmailConnectEnabled,
  syncTestEnabled,
}: GmailManagerProps) {
  const [connection, setConnection] = useState<GmailConnectionStatus | null>(initialConnection);
  const [disclosureOpen, setDisclosureOpen] = useState(false);
  const [confirmDisconnectOpen, setConfirmDisconnectOpen] = useState(false);
  const [connecting, startConnect] = useTransition();
  const [disconnecting, startDisconnect] = useTransition();
  const [syncing, startSync] = useTransition();

  // Show a success toast when the page loads after a successful OAuth return.
  useEffect(() => {
    if (justConnected) {
      toastConfirmed("Gmail connected. Financial-alert review is available when email sync is enabled.");
    }
  }, [justConnected]);

  // Show an error toast when the OAuth flow returned an error code.
  useEffect(() => {
    if (connectError) {
      toastError(humaniseError(connectError));
    }
  }, [connectError]);

  function openDisclosure() {
    setDisclosureOpen(true);
  }

  function handleConnect() {
    setDisclosureOpen(false);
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
            `Sync ${result.status}: ${result.messagesScanned} messages scanned, ${result.candidatesFound} new candidates, ${result.messagesQuarantined} quarantined.`,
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
            Connect a Google account so bank and card alert emails can be reviewed as
            transactions when email sync is enabled.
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
            Cannot send, delete, or modify any email.
          </li>
          <li className="flex items-start gap-2">
            <XCircle className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/60" aria-hidden="true" />
            Does not store raw email content or attachments.
          </li>
          <li className="flex items-start gap-2">
            <XCircle className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/60" aria-hidden="true" />
            Gmail message content and individual records are never sent to AI; aggregate
            Gmail-derived figures require separate consent in Settings &rarr; AI.
          </li>
        </ul>
        <p className="mt-3 text-muted-foreground">
          When email sync is enabled, Spenmate reads sender metadata first. For messages
          matching a supported bank or card alert pattern, it fetches the body text, extracts
          transaction details, and surfaces them for your review. You confirm everything
          before it enters your records.
        </p>
        <p className="mt-3 text-muted-foreground">
          Read the{" "}
          <Link href="/privacy" className="underline underline-offset-2 hover:text-foreground">
            Privacy Policy
          </Link>{" "}
          for full details on how Gmail data is handled.
        </p>
      </div>

      {/* Action row */}
      <div className="flex flex-wrap items-center gap-3">
        {!isActive && gmailConnectEnabled && (
          <Button
            onClick={openDisclosure}
            disabled={connecting || disconnecting}
            aria-haspopup="dialog"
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

        {!isActive && !gmailConnectEnabled && (
          <p className="text-sm text-muted-foreground" role="status" aria-live="polite">
            Gmail connection is not yet available in this release. Check back soon.
          </p>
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

      <GmailConnectDisclosure
        open={disclosureOpen}
        onOpenChange={setDisclosureOpen}
        onConfirm={handleConnect}
        connecting={connecting}
      />

      <ConfirmDialog
        open={confirmDisconnectOpen}
        onOpenChange={setConfirmDisconnectOpen}
        title="Disconnect Gmail?"
        description="Your Gmail OAuth connection will be removed from Spenmate."
        consequences={[
          "Spenmate will attempt to revoke OAuth access at Google (best-effort).",
          "Your stored Gmail credentials are cleared from our database immediately.",
          "Pending, unreviewed Gmail candidates are deleted.",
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
