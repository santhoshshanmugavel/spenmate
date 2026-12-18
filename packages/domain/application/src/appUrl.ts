/**
 * Canonical public base URL for links this application generates
 * (notifications, emails, Telegram/Slack messages, webhook registration).
 *
 * Configuration only -- no deployment host is hardcoded. NEXT_PUBLIC_ is
 * intentional: the same value is needed by server routes and by links rendered
 * to users, and it is inlined for client-visible links.
 */
export function appBaseUrl(): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (configured) return configured.replace(/\/+$/, "");
  if (process.env.NODE_ENV === "production") {
    throw new Error("NEXT_PUBLIC_APP_URL must be configured in production.");
  }
  return "http://localhost:3000";
}
