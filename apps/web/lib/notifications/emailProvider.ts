import { Resend } from "resend";

let _resend: Resend | null = null;

function getResend(): Resend {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error("RESEND_API_KEY is not set");
  if (/[^\x20-\x7E]/.test(key)) throw new Error("RESEND_API_KEY contains non-ASCII characters");
  if (!_resend) _resend = new Resend(key);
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
  eventType?: string;
  financialContext?: Record<string, unknown>;
}

export async function sendNotificationEmail(opts: {
  to: string;
  title: string;
  body: string;
  actionUrl?: string;
  actionLabel?: string;
  eventType?: string;
  financialContext?: Record<string, unknown>;
  emailSubject?: string;
}): Promise<EmailDeliveryResult> {
  return sendRawEmail({
    to: opts.to,
    subject: opts.emailSubject ?? opts.title,
    title: opts.title,
    body: opts.body,
    actionUrl: opts.actionUrl,
    actionLabel: opts.actionLabel ?? (opts.actionUrl ? "View in Spenmate" : undefined),
    eventType: opts.eventType,
    financialContext: opts.financialContext,
  });
}

export async function sendRawEmail(opts: SendEmailOptions): Promise<EmailDeliveryResult> {
  if (!opts.to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(opts.to)) {
    return { ok: false, error: `Invalid recipient address: ${opts.to ?? "(empty)"}` };
  }

  const fromName = process.env.NOTIFICATION_FROM_NAME ?? "Spenmate";
  const fromEmail =
    process.env.NOTIFICATION_FROM_EMAIL ?? "notifications@spencare.santhoshdesign.com";
  const appUrl = (process.env.NEXT_PUBLIC_APP_URL ?? "https://spencare.vercel.app").replace(
    /\/$/,
    "",
  );

  try {
    const resend = getResend();
    const html =
      opts.eventType === "DAILY_SUMMARY" && opts.financialContext
        ? buildDailySummaryEmailHtml(opts.title, appUrl, opts.actionUrl, opts.financialContext)
        : buildEmailHtml(opts.title, opts.body, appUrl, opts.actionUrl, opts.actionLabel, opts.eventType);
    const result = await resend.emails.send({
      from: `${fromName} <${fromEmail}>`,
      to: opts.to,
      subject: opts.subject,
      html,
      text: buildPlainText(opts.title, opts.body, opts.actionUrl),
      ...(opts.replyTo ? { reply_to: opts.replyTo } : {}),
    });

    if (result.error) {
      return { ok: false, error: result.error.message };
    }
    return { ok: true, messageId: result.data?.id };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

// ── Category system ──────────────────────────────────────────────────────────
// Colors derived from globals.css design tokens (oklch → sRGB):
//   --primary:     oklch(0.55 0.24 296) ≈ #7c3aed  violet-600
//   --tinted:      oklch(0.96 0.015 296) ≈ #ede9fe  violet-100
//   --success:     oklch(0.52 0.14 155)  ≈ #16a34a  green-600
//   --warning:     oklch(0.64 0.14 75)   ≈ #d97706  amber-600
//   --destructive: oklch(0.58 0.22 27)   ≈ #dc2626  red-600

interface CategoryStyle {
  label: string;
  badgeBg: string;
  badgeColor: string;
}

const CATEGORIES: Record<string, CategoryStyle> = {
  budget:            { label: "Budget",        badgeBg: "#fef3c7", badgeColor: "#92400e" },
  balance:           { label: "Account",       badgeBg: "#fef3c7", badgeColor: "#92400e" },
  balanceDanger:     { label: "Account Alert", badgeBg: "#fee2e2", badgeColor: "#991b1b" },
  credit:            { label: "Credit",        badgeBg: "#fef3c7", badgeColor: "#92400e" },
  goal:              { label: "Goals",         badgeBg: "#dcfce7", badgeColor: "#166534" },
  bill:              { label: "Bills",         badgeBg: "#fef3c7", badgeColor: "#92400e" },
  billOverdue:       { label: "Bills",         badgeBg: "#fee2e2", badgeColor: "#991b1b" },
  commitment:        { label: "Commitments",   badgeBg: "#fef3c7", badgeColor: "#92400e" },
  commitmentPaid:    { label: "Commitments",   badgeBg: "#dcfce7", badgeColor: "#166534" },
  commitmentDanger:  { label: "Commitments",   badgeBg: "#fee2e2", badgeColor: "#991b1b" },
  cc:                { label: "Credit Card",   badgeBg: "#fef3c7", badgeColor: "#92400e" },
  ccDanger:          { label: "Credit Card",   badgeBg: "#fee2e2", badgeColor: "#991b1b" },
  plan:              { label: "Plans",         badgeBg: "#ede9fe", badgeColor: "#5b21b6" },
  planDanger:        { label: "Plans",         badgeBg: "#fee2e2", badgeColor: "#991b1b" },
  transaction:       { label: "Transactions",  badgeBg: "#fef3c7", badgeColor: "#92400e" },
  security:          { label: "Security",      badgeBg: "#fee2e2", badgeColor: "#991b1b" },
  integration:       { label: "Integrations",  badgeBg: "#ede9fe", badgeColor: "#5b21b6" },
  integrationError:  { label: "Integrations",  badgeBg: "#fef3c7", badgeColor: "#92400e" },
  summary:           { label: "Summary",       badgeBg: "#ede9fe", badgeColor: "#5b21b6" },
  vehicle:           { label: "Vehicle",       badgeBg: "#ede9fe", badgeColor: "#5b21b6" },
  vehicleOverdue:    { label: "Vehicle",       badgeBg: "#fef3c7", badgeColor: "#92400e" },
  vehicleDoc:        { label: "Vehicle",       badgeBg: "#fef3c7", badgeColor: "#92400e" },
  vehicleExpired:    { label: "Vehicle",       badgeBg: "#fee2e2", badgeColor: "#991b1b" },
  general:           { label: "Spenmate",      badgeBg: "#ede9fe", badgeColor: "#5b21b6" },
};

function getCategory(eventType?: string): CategoryStyle {
  if (!eventType) return CATEGORIES.general;
  if (eventType.startsWith("BUDGET_")) return CATEGORIES.budget;
  if (eventType === "BALANCE_NEGATIVE") return CATEGORIES.balanceDanger;
  if (eventType.startsWith("BALANCE_")) return CATEGORIES.balance;
  if (eventType.startsWith("CREDIT_")) return CATEGORIES.credit;
  if (eventType.startsWith("GOAL_")) return CATEGORIES.goal;
  if (eventType === "BILL_OVERDUE") return CATEGORIES.billOverdue;
  if (eventType.startsWith("BILL_")) return CATEGORIES.bill;
  if (eventType === "COMMITMENT_OVERDUE" || eventType === "COMMITMENT_AUTO_PAY_FAILED")
    return CATEGORIES.commitmentDanger;
  if (eventType === "COMMITMENT_AUTO_PAID") return CATEGORIES.commitmentPaid;
  if (eventType.startsWith("COMMITMENT_")) return CATEGORIES.commitment;
  if (eventType === "CC_PAYMENT_OVERDUE" || eventType === "CC_PAYMENT_TODAY")
    return CATEGORIES.ccDanger;
  if (eventType.startsWith("CC_")) return CATEGORIES.cc;
  if (eventType === "PLAN_BUDGET_OVER" || eventType === "PLAN_ITEM_OVERDUE")
    return CATEGORIES.planDanger;
  if (eventType.startsWith("PLAN_")) return CATEGORIES.plan;
  if (eventType.startsWith("TRANSACTION_")) return CATEGORIES.transaction;
  if (eventType.startsWith("SECURITY_")) return CATEGORIES.security;
  if (eventType === "GMAIL_CONNECTION_ERROR") return CATEGORIES.integrationError;
  if (eventType.startsWith("GMAIL_") || eventType.startsWith("MCP_")) return CATEGORIES.integration;
  if (eventType.endsWith("_SUMMARY")) return CATEGORIES.summary;
  if (eventType === "VEHICLE_DOCUMENT_EXPIRED") return CATEGORIES.vehicleExpired;
  if (eventType.startsWith("VEHICLE_DOCUMENT_EXPIR")) return CATEGORIES.vehicleDoc;
  if (eventType === "VEHICLE_MAINTENANCE_OVERDUE" || eventType === "VEHICLE_ODOMETER_OVERDUE")
    return CATEGORIES.vehicleOverdue;
  if (eventType.startsWith("VEHICLE_")) return CATEGORIES.vehicle;
  return CATEGORIES.general;
}

// ── HTML builder ─────────────────────────────────────────────────────────────

function buildEmailHtml(
  title: string,
  body: string,
  appUrl: string,
  actionUrl?: string,
  actionLabel?: string,
  eventType?: string,
): string {
  const cat = getCategory(eventType);
  const logoUrl = `${appUrl}/images/brand/spenmate-logo-dark.png`;
  const manageUrl = `${appUrl}/settings/notifications`;
  const label = escapeHtml(actionLabel ?? "View in Spenmate");

  const ctaRow = actionUrl
    ? `<tr>
        <td style="padding:24px 32px 0 32px;" class="content-pad">
          <!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${escapeAttr(actionUrl)}" style="height:44px;v-text-anchor:middle;width:220px;" arcsize="18%" stroke="f" fillcolor="#7c3aed"><w:anchorlock/><center style="color:#ffffff;font-family:-apple-system,BlinkMacSystemFont,sans-serif;font-size:14px;font-weight:600;">${label}</center></v:roundrect><![endif]-->
          <!--[if !mso]><!-->
          <a href="${escapeAttr(actionUrl)}" target="_blank" style="display:inline-block;background-color:#7c3aed;color:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;font-weight:600;text-decoration:none;padding:12px 24px;border-radius:8px;letter-spacing:0.01em;">
            ${label}
          </a>
          <!--<![endif]-->
        </td>
      </tr>`
    : "";

  return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="X-UA-Compatible" content="IE=edge">
  <meta name="x-apple-disable-message-reformatting">
  <!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript><![endif]-->
  <title>${escapeHtml(title)}</title>
  <style>
    @media only screen and (max-width:620px) {
      .email-container { width:100% !important; }
      .content-pad { padding-left:20px !important; padding-right:20px !important; }
      .header-pad { padding-left:20px !important; padding-right:20px !important; }
      .footer-pad { padding-left:20px !important; padding-right:20px !important; }
    }
  </style>
</head>
<body style="margin:0;padding:0;word-spacing:normal;background-color:#ede9fe;">
  <div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">${escapeHtml(body.slice(0, 100))}&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;</div>

  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#ede9fe;">
    <tr>
      <td align="center" style="padding:28px 16px;">
        <table role="presentation" class="email-container" width="600" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;width:100%;">

          <!-- Brand header — dark violet (#2e1065), matches app sidebar palette -->
          <tr>
            <td style="background-color:#2e1065;border-radius:12px 12px 0 0;padding:22px 32px;" class="header-pad">
              <img src="${escapeAttr(logoUrl)}" alt="Spenmate" height="28" style="display:block;height:28px;border:0;color:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:18px;font-weight:700;" />
            </td>
          </tr>

          <!-- White content card -->
          <tr>
            <td style="background-color:#ffffff;border-radius:0 0 12px 12px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">

                <!-- Category badge -->
                <tr>
                  <td style="padding:24px 32px 0 32px;" class="content-pad">
                    <span style="display:inline-block;background-color:${cat.badgeBg};color:${cat.badgeColor};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:11px;font-weight:700;letter-spacing:0.07em;text-transform:uppercase;padding:4px 10px;border-radius:20px;line-height:1.5;">${escapeHtml(cat.label)}</span>
                  </td>
                </tr>

                <!-- Title -->
                <tr>
                  <td style="padding:14px 32px 0 32px;" class="content-pad">
                    <h1 style="margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:22px;font-weight:700;color:#0f0a1e;line-height:1.3;">${escapeHtml(title)}</h1>
                  </td>
                </tr>

                <!-- Body -->
                <tr>
                  <td style="padding:12px 32px 0 32px;" class="content-pad">
                    <p style="margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:15px;color:#4a4860;line-height:1.65;">${escapeHtml(body)}</p>
                  </td>
                </tr>

                <!-- CTA button (only when actionUrl provided) -->
                ${ctaRow}

                <!-- Spacer before footer -->
                <tr><td style="height:32px;"></td></tr>

                <!-- Footer -->
                <tr>
                  <td style="background-color:#f9f8ff;border-top:1px solid #ede9fe;border-radius:0 0 12px 12px;padding:18px 32px;" class="footer-pad">
                    <p style="margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:12px;color:#9ca3af;text-align:center;line-height:1.6;">
                      You're receiving this because notifications are enabled on your Spenmate account.<br>
                      <a href="${escapeAttr(manageUrl)}" target="_blank" style="color:#7c3aed;text-decoration:none;font-weight:500;">Manage notifications</a>
                    </p>
                  </td>
                </tr>

              </table>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

// ── Daily summary rich email ──────────────────────────────────────────────────

function buildDailySummaryEmailHtml(
  title: string,
  appUrl: string,
  actionUrl: string | undefined,
  ctx: Record<string, unknown>,
): string {
  const logoUrl = `${appUrl}/images/brand/spenmate-logo-dark.png`;
  const manageUrl = `${appUrl}/settings/notifications`;
  const ctaUrl = escapeAttr(actionUrl ?? `${appUrl}/cash-flow`);

  const hasActivity = ctx.hasActivity as boolean | undefined;
  const currency = (ctx.currency as string | undefined) ?? "INR";
  const formattedDate = (ctx.formattedDate as string | undefined) ?? "";
  const spentMinor = (ctx.spentMinor as number | undefined) ?? 0;
  const incomeMinor = (ctx.incomeMinor as number | undefined) ?? 0;
  const netMinor = (ctx.netMinor as number | undefined) ?? 0;
  const categoryBreakdown = (ctx.categoryBreakdown as Array<{ name: string; totalMinor: number }> | undefined) ?? [];
  const topExpenses = (ctx.topExpenses as Array<{ description: string; amountMinor: number; categoryName: string | null }> | undefined) ?? [];
  const topIncomes = (ctx.topIncomes as Array<{ description: string; amountMinor: number }> | undefined) ?? [];

  function fmtAmt(minor: number): string {
    const major = minor / 100;
    if (currency === "INR") return `₹${major.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
    return `${major.toLocaleString("en-US", { maximumFractionDigits: 0 })} ${currency}`;
  }

  const preheader = hasActivity
    ? `${fmtAmt(spentMinor)} spent${incomeMinor > 0 ? ` · ${fmtAmt(incomeMinor)} received` : ""} · ${formattedDate}`
    : `No activity recorded · ${formattedDate}`;

  const headline = hasActivity ? "Your day in money" : "No activity today";

  // Build metric cells
  const metricCells: string[] = [];
  if (incomeMinor > 0) {
    metricCells.push(`<td style="text-align:center;padding:14px 12px;border-right:1px solid #ede9fe;">
      <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:11px;font-weight:600;letter-spacing:0.06em;text-transform:uppercase;color:#9ca3af;margin-bottom:4px;">Income</div>
      <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:18px;font-weight:700;color:#16a34a;">${escapeHtml(fmtAmt(incomeMinor))}</div>
    </td>`);
  }
  metricCells.push(`<td style="text-align:center;padding:14px 12px;${incomeMinor > 0 || netMinor !== -spentMinor ? "border-right:1px solid #ede9fe;" : ""}">
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:11px;font-weight:600;letter-spacing:0.06em;text-transform:uppercase;color:#9ca3af;margin-bottom:4px;">Spent</div>
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:18px;font-weight:700;color:#dc2626;">${escapeHtml(fmtAmt(spentMinor))}</div>
  </td>`);
  const netSign = netMinor >= 0 ? "+" : "";
  const netColor = netMinor >= 0 ? "#16a34a" : "#dc2626";
  metricCells.push(`<td style="text-align:center;padding:14px 12px;">
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:11px;font-weight:600;letter-spacing:0.06em;text-transform:uppercase;color:#9ca3af;margin-bottom:4px;">Net</div>
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:18px;font-weight:700;color:${netColor};">${escapeHtml(netSign + fmtAmt(Math.abs(netMinor)))}</div>
  </td>`);

  const metricsSection = hasActivity ? `
    <tr>
      <td style="padding:20px 32px 0 32px;" class="content-pad">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid #ede9fe;border-radius:8px;">
          <tr>${metricCells.join("")}</tr>
        </table>
      </td>
    </tr>` : `
    <tr>
      <td style="padding:16px 32px 0 32px;" class="content-pad">
        <p style="margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:15px;color:#4a4860;line-height:1.65;">No spending or income was recorded for ${escapeHtml(formattedDate)}.</p>
      </td>
    </tr>`;

  const categorySection = hasActivity && categoryBreakdown.length > 0 ? `
    <tr>
      <td style="padding:24px 32px 0 32px;" class="content-pad">
        <p style="margin:0 0 10px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:13px;font-weight:700;letter-spacing:0.04em;text-transform:uppercase;color:#6b7280;">Where your money went</p>
        ${categoryBreakdown.map(cat => `
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-bottom:6px;">
          <tr>
            <td style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;color:#1f2937;">${escapeHtml(cat.name)}</td>
            <td style="text-align:right;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;font-weight:600;color:#1f2937;">${escapeHtml(fmtAmt(cat.totalMinor))}</td>
          </tr>
        </table>`).join("")}
      </td>
    </tr>` : "";

  const expensesSection = hasActivity && topExpenses.length > 0 ? `
    <tr>
      <td style="padding:20px 32px 0 32px;" class="content-pad">
        <p style="margin:0 0 10px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:13px;font-weight:700;letter-spacing:0.04em;text-transform:uppercase;color:#6b7280;">Today's spending</p>
        ${topExpenses.map(tx => `
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-bottom:6px;">
          <tr>
            <td>
              <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;color:#1f2937;">${escapeHtml(tx.description || "Transaction")}</div>
              ${tx.categoryName ? `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:11px;color:#9ca3af;">${escapeHtml(tx.categoryName)}</div>` : ""}
            </td>
            <td style="text-align:right;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;font-weight:600;color:#dc2626;white-space:nowrap;">${escapeHtml(fmtAmt(tx.amountMinor))}</td>
          </tr>
        </table>`).join("")}
      </td>
    </tr>` : "";

  const incomesSection = hasActivity && topIncomes.length > 0 ? `
    <tr>
      <td style="padding:20px 32px 0 32px;" class="content-pad">
        <p style="margin:0 0 10px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:13px;font-weight:700;letter-spacing:0.04em;text-transform:uppercase;color:#6b7280;">Money received</p>
        ${topIncomes.map(tx => `
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-bottom:6px;">
          <tr>
            <td style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;color:#1f2937;">${escapeHtml(tx.description || "Income")}</td>
            <td style="text-align:right;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;font-weight:600;color:#16a34a;white-space:nowrap;">${escapeHtml(fmtAmt(tx.amountMinor))}</td>
          </tr>
        </table>`).join("")}
      </td>
    </tr>` : "";

  const ctaLabel = hasActivity ? "Review today's activity" : "Open Spenmate";
  const ctaRow = ctaUrl ? `
    <tr>
      <td style="padding:24px 32px 0 32px;" class="content-pad">
        <!--[if !mso]><!-->
        <a href="${ctaUrl}" target="_blank" style="display:inline-block;background-color:#7c3aed;color:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;font-weight:600;text-decoration:none;padding:12px 24px;border-radius:8px;letter-spacing:0.01em;">${escapeHtml(ctaLabel)}</a>
        <!--<![endif]-->
      </td>
    </tr>` : "";

  return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="X-UA-Compatible" content="IE=edge">
  <meta name="x-apple-disable-message-reformatting">
  <title>${escapeHtml(title)}</title>
  <style>
    @media only screen and (max-width:620px) {
      .email-container { width:100% !important; }
      .content-pad { padding-left:20px !important; padding-right:20px !important; }
      .header-pad { padding-left:20px !important; padding-right:20px !important; }
      .footer-pad { padding-left:20px !important; padding-right:20px !important; }
    }
  </style>
</head>
<body style="margin:0;padding:0;word-spacing:normal;background-color:#ede9fe;">
  <div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">${escapeHtml(preheader)}&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;</div>

  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#ede9fe;">
    <tr>
      <td align="center" style="padding:28px 16px;">
        <table role="presentation" class="email-container" width="600" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;width:100%;">

          <tr>
            <td style="background-color:#2e1065;border-radius:12px 12px 0 0;padding:22px 32px;" class="header-pad">
              <img src="${escapeAttr(logoUrl)}" alt="Spenmate" height="28" style="display:block;height:28px;border:0;color:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:18px;font-weight:700;" />
            </td>
          </tr>

          <tr>
            <td style="background-color:#ffffff;border-radius:0 0 12px 12px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">

                <tr>
                  <td style="padding:24px 32px 0 32px;" class="content-pad">
                    <span style="display:inline-block;background-color:#ede9fe;color:#5b21b6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:11px;font-weight:700;letter-spacing:0.07em;text-transform:uppercase;padding:4px 10px;border-radius:20px;line-height:1.5;">Summary</span>
                  </td>
                </tr>

                <tr>
                  <td style="padding:14px 32px 0 32px;" class="content-pad">
                    <h1 style="margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:22px;font-weight:700;color:#0f0a1e;line-height:1.3;">${escapeHtml(headline)}</h1>
                  </td>
                </tr>

                ${formattedDate ? `<tr>
                  <td style="padding:4px 32px 0 32px;" class="content-pad">
                    <p style="margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:13px;color:#9ca3af;">${escapeHtml(formattedDate)}</p>
                  </td>
                </tr>` : ""}

                ${metricsSection}
                ${categorySection}
                ${expensesSection}
                ${incomesSection}
                ${ctaRow}

                <tr><td style="height:32px;"></td></tr>

                <tr>
                  <td style="background-color:#f9f8ff;border-top:1px solid #ede9fe;border-radius:0 0 12px 12px;padding:18px 32px;" class="footer-pad">
                    <p style="margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:12px;color:#9ca3af;text-align:center;line-height:1.6;">
                      You're receiving this because notifications are enabled on your Spenmate account.<br>
                      <a href="${escapeAttr(manageUrl)}" target="_blank" style="color:#7c3aed;text-decoration:none;font-weight:500;">Manage notifications</a>
                    </p>
                  </td>
                </tr>

              </table>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function buildPlainText(title: string, body: string, actionUrl?: string): string {
  const lines = [title, "", body];
  if (actionUrl) lines.push("", `→ ${actionUrl}`);
  return lines.join("\n");
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeAttr(url: string): string {
  if (!/^https?:\/\//i.test(url)) return "";
  return url.replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
