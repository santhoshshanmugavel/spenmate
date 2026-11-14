/**
 * Email delivery via Resend.
 * Domain: spencare.santhoshdesign.com
 * Sender: Spencare <notifications@spencare.santhoshdesign.com>
 *
 * sendNotificationEmail — user notification emails (HTML + plain text)
 * sendRawEmail          — escape hatch for custom subject/template
 *
 * Delivery tracking: Resend webhooks hit /api/webhooks/resend and update
 * notification_deliveries via the Svix-signed payload.
 */

import { Resend } from "resend";

let _resend: Resend | null = null;

function getResend(): Resend {
  if (!_resend) {
    const key = process.env.RESEND_API_KEY;
    if (!key) throw new Error("RESEND_API_KEY is not configured.");
    // Validate key is pure ASCII — non-ASCII chars (e.g. emoji from clipboard)
    // cause a ByteString crash in Node.js fetch headers.
    if (/[^\x20-\x7E]/.test(key)) {
      throw new Error(
        "RESEND_API_KEY contains invalid characters. Re-copy the key from the Resend dashboard (plain text only).",
      );
    }
    _resend = new Resend(key);
  }
  return _resend;
}

export interface EmailDeliveryResult {
  ok: boolean;
  messageId?: string;
  error?: string;
}

export interface SendEmailOptions {
  to: string;
  subject: string;
  title: string;
  body: string;
  actionUrl?: string;
  actionLabel?: string;
  replyTo?: string;
}

export async function sendNotificationEmail(opts: {
  to: string;
  title: string;
  body: string;
  actionUrl?: string;
  actionLabel?: string;
}): Promise<EmailDeliveryResult> {
  return sendRawEmail({
    to: opts.to,
    subject: opts.title,
    title: opts.title,
    body: opts.body,
    actionUrl: opts.actionUrl,
    actionLabel: opts.actionLabel,
  });
}

export async function sendRawEmail(opts: SendEmailOptions): Promise<EmailDeliveryResult> {
  const fromName = process.env.NOTIFICATION_FROM_NAME ?? "Spencare";
  const fromEmail =
    process.env.NOTIFICATION_FROM_EMAIL ?? "notifications@spencare.santhoshdesign.com";
  const replyTo = opts.replyTo ?? process.env.EMAIL_REPLY_TO;

  const html = buildEmailHtml(opts.title, opts.body, opts.actionUrl, opts.actionLabel);
  const text = buildPlainText(opts.title, opts.body, opts.actionUrl);

  try {
    const resend = getResend();
    const payload: Parameters<typeof resend.emails.send>[0] = {
      from: `${fromName} <${fromEmail}>`,
      to: opts.to,
      subject: opts.subject,
      html,
      text,
    };
    if (replyTo) payload.replyTo = replyTo;

    const { data, error } = await resend.emails.send(payload);

    if (error) {
      return { ok: false, error: error.message };
    }
    return { ok: true, messageId: data?.id };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Unknown error" };
  }
}

// ── HTML template ──────────────────────────────────────────────────────────────
// Spencare brand: dark teal (#0d6b6e) primary, clean sans-serif, responsive.

function buildEmailHtml(
  title: string,
  body: string,
  actionUrl?: string,
  actionLabel?: string,
): string {
  const ctaBlock = actionUrl
    ? `<tr>
         <td style="padding:0 32px 32px">
           <a href="${escapeAttr(actionUrl)}"
              style="display:inline-block;padding:12px 24px;background:#0d6b6e;color:#fff;
                     text-decoration:none;border-radius:8px;font-size:14px;font-weight:600;
                     letter-spacing:0.01em">
             ${escapeHtml(actionLabel ?? "Open in Spencare")}
           </a>
         </td>
       </tr>`
    : "";

  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "https://spencare.vercel.app";
  const settingsUrl = `${appUrl}/settings/notifications`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript><![endif]-->
</head>
<body style="margin:0;padding:0;background:#f0f4f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;-webkit-text-size-adjust:100%">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f0f4f4;padding:40px 16px">
    <tr>
      <td align="center">
        <!-- Card -->
        <table role="presentation" width="100%" style="max-width:560px" cellpadding="0" cellspacing="0">

          <!-- Header / wordmark -->
          <tr>
            <td style="padding:0 0 20px">
              <table role="presentation" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="background:#0d6b6e;border-radius:10px;padding:8px 14px">
                    <span style="font-size:15px;font-weight:700;color:#fff;letter-spacing:-0.02em">Spencare</span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Body card -->
          <tr>
            <td style="background:#ffffff;border-radius:14px;overflow:hidden;box-shadow:0 1px 6px rgba(0,0,0,.07)">

              <!-- Title stripe -->
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="padding:28px 32px 20px;border-bottom:1px solid #f0f0f0">
                    <h1 style="margin:0;font-size:19px;font-weight:600;color:#0d1117;line-height:1.35">${escapeHtml(title)}</h1>
                  </td>
                </tr>
                <tr>
                  <td style="padding:20px 32px ${actionUrl ? "16px" : "28px"}">
                    <p style="margin:0;font-size:15px;color:#3d4451;line-height:1.65">${escapeHtml(body)}</p>
                  </td>
                </tr>
                ${ctaBlock}
              </table>

            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding:20px 4px 0">
              <p style="margin:0;font-size:12px;color:#8a9099;line-height:1.6">
                You're receiving this because email notifications are enabled in your Spencare account.
                <a href="${escapeAttr(settingsUrl)}" style="color:#0d6b6e;text-decoration:none">Manage your preferences</a>.
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

// ── Plain-text alternative ────────────────────────────────────────────────────

function buildPlainText(title: string, body: string, actionUrl?: string): string {
  const lines = [`Spencare`, ``, title, `─`.repeat(Math.min(title.length, 60)), ``, body];
  if (actionUrl) {
    lines.push(``, `Open in Spencare:`, actionUrl);
  }
  lines.push(``, `—`, `Manage notifications: ${process.env.NEXT_PUBLIC_APP_URL ?? "https://spencare.vercel.app"}/settings/notifications`);
  return lines.join("\n");
}

// ── Escape helpers ─────────────────────────────────────────────────────────────

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeAttr(url: string): string {
  // Allow only http/https URLs in href/action attributes
  if (!/^https?:\/\//i.test(url)) return "#";
  return url.replace(/"/g, "%22");
}
