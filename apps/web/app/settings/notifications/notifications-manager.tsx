"use client";

import { useState, useCallback, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import {
  Bell,
  Send,
  CheckCircle2,
  ExternalLink,
  Unlink,
  Copy,
  RefreshCw,
  Mail,
  MessageSquare,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Loader } from "@/components/spencare/loader";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import type { ChannelConnectionRow, NotificationPreferenceRow } from "@spencare/domain-application";

interface NotificationsManagerProps {
  channelConnections: ChannelConnectionRow[];
  preferences: NotificationPreferenceRow[];
  emailConfigured: boolean;
  slackJustConnected?: boolean;
  slackConnectFailed?: boolean;
  slackNeedsReconnect?: boolean;
}

type TelegramPhase =
  | "idle"       // Not connected
  | "fetching"   // Generating token
  | "waiting"    // Link opened, polling for connection
  | "connected"  // Successfully linked
  | "error";     // Something went wrong

type TestState = "idle" | "sending" | "sent" | "error";

const POLL_INTERVAL_MS = 3000;
const POLL_MAX_COUNT = 40; // 2 minutes

export function NotificationsManager({
  channelConnections,
  preferences,
  emailConfigured,
  slackJustConnected,
  slackConnectFailed,
  slackNeedsReconnect,
}: NotificationsManagerProps) {
  const router = useRouter();
  const [prefs, setPrefs] = useState(preferences);
  const [connections, setConnections] = useState(channelConnections);

  // ── Telegram ──────────────────────────────────────────────────────────────
  const telegramConnection = connections.find((c) => c.channel === "telegram" && c.status === "connected");

  const [telegramPhase, setTelegramPhase] = useState<TelegramPhase>(
    telegramConnection ? "connected" : "idle",
  );
  const [telegramDeepLink, setTelegramDeepLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [telegramTestState, setTelegramTestState] = useState<TestState>("idle");
  const [disconnecting, setDisconnecting] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pollCount = useRef(0);

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
    pollCount.current = 0;
  }, []);

  useEffect(() => {
    return () => stopPolling();
  }, [stopPolling]);

  const startPolling = useCallback(() => {
    stopPolling();
    pollCount.current = 0;

    pollRef.current = setInterval(async () => {
      pollCount.current += 1;
      if (pollCount.current > POLL_MAX_COUNT) {
        stopPolling();
        return;
      }

      try {
        const res = await fetch("/api/notifications/channels/telegram");
        if (!res.ok) return;
        const data = (await res.json()) as { connection: ChannelConnectionRow | null };
        if (data.connection?.status === "connected") {
          stopPolling();
          setConnections((prev) => {
            const filtered = prev.filter((c) => c.channel !== "telegram");
            return [...filtered, data.connection!];
          });
          setTelegramPhase("connected");
          setTelegramDeepLink(null);
        }
      } catch {
        // Network error — keep polling
      }
    }, POLL_INTERVAL_MS);
  }, [stopPolling]);

  // ── Email ─────────────────────────────────────────────────────────────────
  const [emailTestState, setEmailTestState] = useState<TestState>("idle");

  // ── Slack ─────────────────────────────────────────────────────────────────
  const slackConnection = connections.find((c) => c.channel === "slack" && c.status === "connected");
  const [slackConnectError, setSlackConnectError] = useState(slackConnectFailed ?? false);
  const [slackTestState, setSlackTestState] = useState<TestState>("idle");
  const [slackDisconnecting, setSlackDisconnecting] = useState(false);
  const [confirmSlackDisconnect, setConfirmSlackDisconnect] = useState(false);

  // Clean up ?slackConnected=1 / ?slackError=1 from URL after mount
  useEffect(() => {
    if (slackJustConnected || slackConnectFailed) {
      const url = new URL(window.location.href);
      url.searchParams.delete("slackConnected");
      url.searchParams.delete("slackError");
      router.replace(url.pathname + (url.searchParams.size > 0 ? "?" + url.searchParams.toString() : ""), { scroll: false });
    }
  }, [slackJustConnected, slackConnectFailed, router]);

  // ── Shared helpers ────────────────────────────────────────────────────────
  const setChannelEnabled = useCallback(async (channel: string, enabled: boolean) => {
    const res = await fetch("/api/notifications/preferences", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ channel, enabled }),
    });
    if (!res.ok) return;
    setPrefs((prev) => {
      const existing = prev.findIndex((p) => p.channel === channel && p.event_type === null);
      if (existing >= 0) {
        return prev.map((p, i) => (i === existing ? { ...p, enabled } : p));
      }
      return [...prev, { channel, enabled, event_type: null } as NotificationPreferenceRow];
    });
  }, []);

  // ── Telegram handlers ─────────────────────────────────────────────────────
  async function handleTelegramConnect() {
    setTelegramPhase("fetching");
    try {
      const res = await fetch("/api/notifications/telegram/connect", { method: "POST" });
      if (!res.ok) {
        setTelegramPhase("error");
        return;
      }
      const data = (await res.json()) as { url: string };
      setTelegramDeepLink(data.url);
      setTelegramPhase("waiting");
      window.open(data.url, "_blank", "noopener,noreferrer");
      startPolling();
    } catch {
      setTelegramPhase("error");
    }
  }

  async function handleCopyLink() {
    if (!telegramDeepLink) return;
    try {
      await navigator.clipboard.writeText(telegramDeepLink);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard unavailable
    }
  }

  async function handleRetry() {
    setTelegramPhase("idle");
    setTelegramDeepLink(null);
    stopPolling();
  }

  async function handleTelegramTest() {
    setTelegramTestState("sending");
    try {
      const res = await fetch("/api/notifications/telegram/test", { method: "POST" });
      setTelegramTestState(res.ok ? "sent" : "error");
      if (res.ok) setTimeout(() => setTelegramTestState("idle"), 3000);
    } catch {
      setTelegramTestState("error");
    }
  }

  async function handleTelegramDisconnect() {
    if (!confirmDisconnect) {
      setConfirmDisconnect(true);
      return;
    }
    setDisconnecting(true);
    setConfirmDisconnect(false);
    try {
      const res = await fetch("/api/notifications/channels/telegram", { method: "DELETE" });
      if (!res.ok) return;
      setConnections((prev) => prev.filter((c) => c.channel !== "telegram"));
      setTelegramPhase("idle");
      setTelegramDeepLink(null);
      await setChannelEnabled("telegram", false);
    } finally {
      setDisconnecting(false);
    }
  }

  // ── Email handlers ────────────────────────────────────────────────────────
  async function handleEmailTest() {
    setEmailTestState("sending");
    try {
      const res = await fetch("/api/notifications/email/test", { method: "POST" });
      setEmailTestState(res.ok ? "sent" : "error");
      if (res.ok) setTimeout(() => setEmailTestState("idle"), 3000);
    } catch {
      setEmailTestState("error");
    }
  }

  // ── Slack handlers ────────────────────────────────────────────────────────
  async function handleSlackTest() {
    setSlackTestState("sending");
    try {
      const res = await fetch("/api/notifications/slack/test", { method: "POST" });
      setSlackTestState(res.ok ? "sent" : "error");
      if (res.ok) setTimeout(() => setSlackTestState("idle"), 3000);
    } catch {
      setSlackTestState("error");
    }
  }

  async function handleSlackDisconnect() {
    setSlackDisconnecting(true);
    setConfirmSlackDisconnect(false);
    try {
      const res = await fetch("/api/notifications/channels/slack", { method: "DELETE" });
      if (!res.ok) return;
      setConnections((prev) => prev.filter((c) => c.channel !== "slack"));
      await setChannelEnabled("slack", false);
    } finally {
      setSlackDisconnecting(false);
    }
  }

  // ── Derived preference lookups ────────────────────────────────────────────
  const emailPref = prefs.find((p) => p.channel === "email" && p.event_type === null);
  const emailEnabled = emailPref?.enabled ?? false;

  return (
    <div className="space-y-8">
      <section>
        <h2 className="text-base font-semibold text-foreground mb-1">Channels</h2>
        <p className="text-sm text-muted-foreground mb-4">
          Choose how Spenmate reaches you when something matters.
        </p>

        <div className="divide-y divide-border rounded-xl border border-border bg-card px-4">
          {/* In-app — always on */}
          <div className="flex items-start gap-4 py-4">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted">
              <Bell className="size-5 text-muted-foreground" aria-hidden="true" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-foreground">In-app</p>
              <p className="text-xs text-muted-foreground mt-0.5">Bell icon in the sidebar. Always on.</p>
            </div>
            <div className="shrink-0 flex items-center">
              <Switch
                id="channel-in_app"
                checked={true}
                disabled
                aria-label="In-app notifications (always on)"
              />
            </div>
          </div>

          {/* Email */}
          <div className="py-4">
            <div className="flex items-start gap-4">
              <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted">
                <Mail className="size-5 text-muted-foreground" aria-hidden="true" />
              </div>

              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-foreground">Email</p>
                {emailConfigured ? (
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Notifications sent to your account email address.
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Not configured. Contact your administrator to enable email notifications.
                  </p>
                )}
              </div>

              <div className="shrink-0 flex items-center">
                {emailConfigured ? (
                  <Switch
                    id="channel-email"
                    checked={emailEnabled}
                    onCheckedChange={(checked) => void setChannelEnabled("email", checked)}
                    aria-label="Email notifications"
                  />
                ) : (
                  <span className="text-xs text-muted-foreground">Unavailable</span>
                )}
              </div>
            </div>

            {emailConfigured && emailEnabled && (
              <div className="mt-3 ml-14">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void handleEmailTest()}
                  disabled={emailTestState === "sending"}
                  className={cn(
                    "h-8 text-xs",
                    emailTestState === "sent" && "text-success",
                    emailTestState === "error" && "text-destructive",
                  )}
                >
                  {emailTestState === "sending" ? (
                    <Loader size={12} className="mr-1.5" />
                  ) : emailTestState === "sent" ? (
                    <CheckCircle2 className="size-3.5 mr-1.5" aria-hidden="true" />
                  ) : (
                    <Mail className="size-3.5 mr-1.5" aria-hidden="true" />
                  )}
                  {emailTestState === "sent"
                    ? "Sent!"
                    : emailTestState === "error"
                      ? "Delivery failed"
                      : "Send test email"}
                </Button>
              </div>
            )}
          </div>

          {/* Telegram */}
          <div className="py-4">
            <div className="flex items-start gap-4">
              <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted">
                <Send className="size-5 text-muted-foreground" aria-hidden="true" />
              </div>

              <div className="flex-1 min-w-0">
                {telegramPhase === "connected" && telegramConnection ? (
                  <>
                    <p className="text-sm font-medium text-foreground">Telegram</p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Connected
                      {telegramConnection.display_name ? ` as ${telegramConnection.display_name}` : ""}
                    </p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Spensa can send important financial updates here.
                    </p>
                  </>
                ) : telegramPhase === "waiting" ? (
                  <>
                    <p className="text-sm font-medium text-foreground">Telegram</p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Waiting for you to complete the connection in Telegram…
                    </p>
                  </>
                ) : telegramPhase === "error" ? (
                  <>
                    <p className="text-sm font-medium text-foreground">Telegram</p>
                    <p className="text-xs text-destructive mt-0.5">
                      Something went wrong. Please try again.
                    </p>
                  </>
                ) : (
                  <>
                    <p className="text-sm font-medium text-foreground">Telegram</p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Send notifications to your Telegram account via @Spencare_bot
                    </p>
                  </>
                )}
              </div>

              <div className="shrink-0 flex items-center gap-2">
                {telegramPhase === "connected" ? (
                  <>
                    <CheckCircle2 className="size-4 text-success" aria-hidden="true" />
                    {confirmDisconnect ? (
                      <>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setConfirmDisconnect(false)}
                          className="h-8 px-2 text-xs text-muted-foreground"
                        >
                          Cancel
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void handleTelegramDisconnect()}
                          disabled={disconnecting}
                          className="h-8 px-2 text-xs text-destructive hover:text-destructive"
                        >
                          {disconnecting ? (
                            <Loader size={12} />
                          ) : (
                            <Unlink className="size-3.5" aria-hidden="true" />
                          )}
                          <span className="ml-1.5">Confirm</span>
                        </Button>
                      </>
                    ) : (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => void handleTelegramDisconnect()}
                        className="h-8 px-2 text-xs text-muted-foreground hover:text-destructive"
                      >
                        <Unlink className="size-3.5" aria-hidden="true" />
                        <span className="ml-1.5">Disconnect</span>
                      </Button>
                    )}
                  </>
                ) : telegramPhase === "waiting" ? (
                  <Loader size={14} className="text-muted-foreground" />
                ) : telegramPhase === "fetching" ? (
                  <Button variant="outline" size="sm" disabled className="h-8 text-xs">
                    <Loader size={12} className="mr-1.5" />
                    Preparing…
                  </Button>
                ) : telegramPhase === "error" ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void handleRetry()}
                    className="h-8 text-xs"
                  >
                    <RefreshCw className="size-3.5 mr-1.5" aria-hidden="true" />
                    Try again
                  </Button>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void handleTelegramConnect()}
                    className="h-8 text-xs"
                  >
                    <ExternalLink className="size-3.5 mr-1.5" aria-hidden="true" />
                    Connect
                  </Button>
                )}
              </div>
            </div>

            {telegramPhase === "connected" && (
              <div className="mt-3 ml-14">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void handleTelegramTest()}
                  disabled={telegramTestState === "sending"}
                  className={cn(
                    "h-8 text-xs",
                    telegramTestState === "sent" && "text-success",
                    telegramTestState === "error" && "text-destructive",
                  )}
                >
                  {telegramTestState === "sending" ? (
                    <Loader size={12} className="mr-1.5" />
                  ) : telegramTestState === "sent" ? (
                    <CheckCircle2 className="size-3.5 mr-1.5" aria-hidden="true" />
                  ) : (
                    <Send className="size-3.5 mr-1.5" aria-hidden="true" />
                  )}
                  {telegramTestState === "sent"
                    ? "Sent!"
                    : telegramTestState === "error"
                      ? "Delivery failed"
                      : "Send test message"}
                </Button>
              </div>
            )}

            {telegramPhase === "waiting" && telegramDeepLink ? (
              <div className="mt-3 ml-14 rounded-lg bg-muted px-3 py-2.5 space-y-2">
                <p className="text-xs text-muted-foreground">
                  Telegram should have opened. Press <strong>Start</strong> in the bot chat to complete
                  the connection.
                </p>
                <div className="flex items-center gap-2">
                  <a
                    href={telegramDeepLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-primary underline underline-offset-2"
                  >
                    <ExternalLink className="size-3" aria-hidden="true" />
                    Open Telegram
                  </a>
                  <span className="text-xs text-muted-foreground">·</span>
                  <button
                    type="button"
                    onClick={() => void handleCopyLink()}
                    className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                  >
                    <Copy className="size-3" aria-hidden="true" />
                    {copied ? "Copied!" : "Copy link"}
                  </button>
                </div>
              </div>
            ) : null}
          </div>

          {/* Slack */}
          <div className="py-4">
            <div className="flex items-start gap-4">
              <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted">
                <MessageSquare className="size-5 text-muted-foreground" aria-hidden="true" />
              </div>

              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-foreground">Slack</p>
                {slackConnection && slackNeedsReconnect ? (
                  <p className="text-xs text-amber-600 mt-0.5">
                    Reconnection required to enable DM delivery.
                  </p>
                ) : slackConnection ? (
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Connected to {slackConnection.display_name ?? "your workspace"}
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Receive notifications as direct messages in Slack.
                  </p>
                )}
                {slackConnectError && (
                  <p className="text-xs text-destructive mt-0.5">
                    Connection failed. Please try again.
                  </p>
                )}
              </div>

              <div className="shrink-0 flex items-center gap-2">
                {slackConnection && slackNeedsReconnect ? (
                  <>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => { window.location.href = "/api/notifications/slack/connect"; }}
                      className="h-8 text-xs"
                    >
                      <RefreshCw className="size-3.5 mr-1.5" aria-hidden="true" />
                      Reconnect
                    </Button>
                    {confirmSlackDisconnect ? (
                      <>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setConfirmSlackDisconnect(false)}
                          className="h-8 px-2 text-xs text-muted-foreground"
                        >
                          Cancel
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void handleSlackDisconnect()}
                          disabled={slackDisconnecting}
                          className="h-8 px-2 text-xs text-destructive hover:text-destructive"
                        >
                          {slackDisconnecting ? (
                            <Loader size={12} />
                          ) : (
                            <Unlink className="size-3.5" aria-hidden="true" />
                          )}
                          <span className="ml-1.5">Confirm</span>
                        </Button>
                      </>
                    ) : (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setConfirmSlackDisconnect(true)}
                        className="h-8 px-2 text-xs text-muted-foreground hover:text-destructive"
                      >
                        <Unlink className="size-3.5" aria-hidden="true" />
                        <span className="ml-1.5">Disconnect</span>
                      </Button>
                    )}
                  </>
                ) : slackConnection ? (
                  <>
                    <CheckCircle2 className="size-4 text-success" aria-hidden="true" />
                    {confirmSlackDisconnect ? (
                      <>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setConfirmSlackDisconnect(false)}
                          className="h-8 px-2 text-xs text-muted-foreground"
                        >
                          Cancel
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void handleSlackDisconnect()}
                          disabled={slackDisconnecting}
                          className="h-8 px-2 text-xs text-destructive hover:text-destructive"
                        >
                          {slackDisconnecting ? (
                            <Loader size={12} />
                          ) : (
                            <Unlink className="size-3.5" aria-hidden="true" />
                          )}
                          <span className="ml-1.5">Confirm</span>
                        </Button>
                      </>
                    ) : (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setConfirmSlackDisconnect(true)}
                        className="h-8 px-2 text-xs text-muted-foreground hover:text-destructive"
                      >
                        <Unlink className="size-3.5" aria-hidden="true" />
                        <span className="ml-1.5">Disconnect</span>
                      </Button>
                    )}
                  </>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => { window.location.href = "/api/notifications/slack/connect"; }}
                    className="h-8 text-xs"
                  >
                    <ExternalLink className="size-3.5 mr-1.5" aria-hidden="true" />
                    Connect
                  </Button>
                )}
              </div>
            </div>

            {slackConnection && (
              <div className="mt-3 ml-14">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void handleSlackTest()}
                  disabled={slackTestState === "sending"}
                  className={cn(
                    "h-8 text-xs",
                    slackTestState === "sent" && "text-success",
                    slackTestState === "error" && "text-destructive",
                  )}
                >
                  {slackTestState === "sending" ? (
                    <Loader size={12} className="mr-1.5" />
                  ) : slackTestState === "sent" ? (
                    <CheckCircle2 className="size-3.5 mr-1.5" aria-hidden="true" />
                  ) : (
                    <MessageSquare className="size-3.5 mr-1.5" aria-hidden="true" />
                  )}
                  {slackTestState === "sent"
                    ? "Sent!"
                    : slackTestState === "error"
                      ? "Delivery failed"
                      : "Send test message"}
                </Button>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Alert category toggles */}
      <section>
        <h2 className="text-base font-semibold text-foreground mb-1">Alert types</h2>
        <p className="text-sm text-muted-foreground mb-4">
          Turn off entire categories when they're not relevant to you.
        </p>

        <div className="divide-y divide-border rounded-xl border border-border bg-card px-4">
          {ALERT_CATEGORIES.map((cat) => {
            const pref = prefs.find(
              (p) => p.channel === "in_app" && p.event_type === cat.eventTypePrefix,
            );
            const enabled = pref ? pref.enabled : true;
            return (
              <div key={cat.key} className="flex items-center gap-4 py-3.5">
                <div className="flex-1 min-w-0">
                  <Label
                    htmlFor={`cat-${cat.key}`}
                    className="text-sm font-medium text-foreground cursor-pointer"
                  >
                    {cat.label}
                  </Label>
                  <p className="text-xs text-muted-foreground mt-0.5">{cat.description}</p>
                </div>
                <Switch
                  id={`cat-${cat.key}`}
                  checked={enabled}
                  onCheckedChange={async (checked) => {
                    await fetch("/api/notifications/preferences", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({
                        channel: "in_app",
                        eventType: cat.eventTypePrefix,
                        enabled: checked,
                      }),
                    });
                    setPrefs((prev) => {
                      const idx = prev.findIndex(
                        (p) =>
                          p.channel === "in_app" && p.event_type === cat.eventTypePrefix,
                      );
                      if (idx >= 0)
                        return prev.map((p, i) => (i === idx ? { ...p, enabled: checked } : p));
                      return [
                        ...prev,
                        {
                          channel: "in_app",
                          event_type: cat.eventTypePrefix,
                          enabled: checked,
                        } as NotificationPreferenceRow,
                      ];
                    });
                  }}
                  aria-label={`Toggle ${cat.label} notifications`}
                />
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}

const ALERT_CATEGORIES = [
  {
    key: "budget",
    label: "Budget alerts",
    description: "When your spending approaches or passes a budget limit",
    eventTypePrefix: "BUDGET",
  },
  {
    key: "balance",
    label: "Balance warnings",
    description: "When an account balance drops low or goes negative",
    eventTypePrefix: "BALANCE",
  },
  {
    key: "credit",
    label: "Credit card alerts",
    description: "When a credit card approaches or reaches its limit",
    eventTypePrefix: "CREDIT",
  },
  {
    key: "commitment",
    label: "Commitment reminders",
    description: "Upcoming and overdue planned commitment payment reminders",
    eventTypePrefix: "COMMITMENT",
  },
  {
    key: "bill",
    label: "Bill reminders",
    description: "Upcoming and overdue bill payment reminders",
    eventTypePrefix: "BILL",
  },
  {
    key: "goal",
    label: "Goal alerts",
    description: "Contribution reminders and milestone updates for your savings goals",
    eventTypePrefix: "GOAL",
  },
  {
    key: "plan",
    label: "Plan alerts",
    description: "Upcoming and overdue Plan items, budget risk, and Plan completion",
    eventTypePrefix: "PLAN",
  },
  {
    key: "daily_summary",
    label: "Daily summary",
    description: "A brief look at your day's spending and income, sent each evening",
    eventTypePrefix: "DAILY_SUMMARY",
  },
  {
    key: "vehicle",
    label: "Vehicle reminders",
    description: "Maintenance due dates, service intervals, and document expiry alerts",
    eventTypePrefix: "VEHICLE",
  },
  {
    key: "security",
    label: "Security alerts",
    description: "Password changes, new logins, and 2FA changes",
    eventTypePrefix: "SECURITY",
  },
] as const;
