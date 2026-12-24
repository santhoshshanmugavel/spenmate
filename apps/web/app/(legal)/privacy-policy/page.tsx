import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Privacy Policy — Spenmate",
};

export default function PrivacyPolicyPage() {
  return (
    <>
      <h1>Privacy Policy</h1>
      <p className="text-muted-foreground">Last updated: December 2026</p>

      <p>
        Spenmate (&ldquo;we&rdquo;, &ldquo;us&rdquo;, &ldquo;our&rdquo;) is a personal finance
        management application. This policy describes what data we collect, how we use it, and
        your rights over it. Spenmate is a single-tenant app: your financial data is yours and
        is never shared with other users.
      </p>

      <h2>1. Data We Collect</h2>
      <p>We collect only what is needed to provide the service:</p>
      <ul>
        <li>
          <strong>Account data:</strong> your email address and a hashed password (or Google
          OAuth token if you use &ldquo;Sign in with Google&rdquo;).
        </li>
        <li>
          <strong>Profile data:</strong> display name, currency preference, and time zone
          (used to send your daily summary at the right local time).
        </li>
        <li>
          <strong>Financial data you enter:</strong> accounts, transactions, budgets, goals,
          bills, and categories. All of this is data you type or import — we never connect to
          your bank.
        </li>
        <li>
          <strong>Uploaded files:</strong> CSV transaction imports and plan attachments are
          stored in Supabase Storage under your account and are not accessible to anyone else.
        </li>
        <li>
          <strong>Device notification text (Android) — retired:</strong> the Spenmate Android
          app and notification-capture feature were retired in December 2026. We no longer
          collect device notification data. If you previously installed the Spenmate Android app
          and granted notification-listener access, removing the server-side capture code does
          not automatically revoke that permission on your device. You should uninstall the app
          and remove its notification-listener permission in Android Settings &rarr; Apps &rarr;
          Special app access &rarr; Notification access &rarr; Spenmate. For questions about
          historical notification data, contact <strong>hello@spencare.app</strong>.
        </li>
        <li>
          <strong>Gmail transaction emails — retired:</strong> the Gmail integration was
          retired in December 2026. We no longer connect to or scan Gmail accounts.
          Previously, when this feature was active, we requested the{" "}
          <code>gmail.readonly</code> scope to scan financial emails. We stored email headers
          (subject line, sender address, receipt timestamp) and Gmail message identifiers
          alongside extracted financial data (amounts, dates, merchant names). The email body
          and PDF attachment content were not stored. OAuth tokens were encrypted at rest using
          AES-256-GCM. If you previously connected Gmail, see &ldquo;Data Retention&rdquo; and
          &ldquo;Your Rights and Controls&rdquo; below for how that historical data is handled.
        </li>
        <li>
          <strong>AI provider keys (optional):</strong> if you configure an AI provider (Google
          Gemini, OpenAI, or Anthropic Claude), we store your API key encrypted at rest using
          AES-256-GCM. Your key is used only on your behalf to power Spensa, the in-app AI
          assistant. If you do not configure a key, Spensa uses a platform-managed
           Google Gemini key — see “Third-Party Services” below.
        </li>
        <li>
          <strong>Telegram chat ID (optional):</strong> if you connect Telegram for
          notifications, we store your Telegram chat ID encrypted at rest. We use it only to
          deliver the notifications you configure.
        </li>
        <li>
          <strong>Two-factor authentication secret (optional):</strong> if you enable TOTP
          two-factor authentication, the TOTP secret is stored encrypted at rest using
          AES-256-GCM.
        </li>
        <li>
          <strong>Usage analytics:</strong> we use Microsoft Clarity to understand how the
          web app is used (session replays, heatmaps). No financial figures are captured by
          Clarity. Analytics are disabled when Privacy Mode is active.
        </li>
      </ul>

      <h2>2. How We Use Your Data</h2>
      <ul>
        <li>To provide and operate the Spenmate service.</li>
        <li>To deliver in-app, Telegram, and email notifications you opt into.</li>
        <li>
          To send a daily financial summary at your configured local time (you can disable
          this in Settings &rarr; Notifications).
        </li>
        <li>
          To power Spensa, the AI assistant. When you have configured your own AI provider
          key, Spensa uses it. When you have not, Spensa uses a platform-managed Google
          Gemini key (see “Third-Party Services” below). In both cases, your query and
          relevant financial context are sent to the AI provider. When Privacy Mode is
          active, all financial figures are masked before Spensa or any AI provider sees
          them.
        </li>
        <li>To authenticate you and protect your account (passwords, 2FA, session tokens).</li>
        <li>To improve the product via aggregated, anonymised usage analytics.</li>
      </ul>

      <h2>3. Third-Party Services</h2>
      <p>We use the following third-party services. Each processes data only as described:</p>
      <ul>
        <li>
          <strong>Supabase</strong> (Supabase Inc., USA) — database, authentication, and file
          storage. All data is stored in the ap-southeast-2 (Sydney) region. Supabase processes
          data under its own{" "}
          <a href="https://supabase.com/privacy" target="_blank" rel="noopener noreferrer">
            privacy policy
          </a>
          .
        </li>
        <li>
          <strong>Google</strong> (Google LLC, USA) — optional social sign-in
          (&ldquo;Sign in with Google&rdquo;) and AI query processing via the Gemini API.
          When you use Spensa without your own provider key (Settings → AI),
          your query and financial context are sent to Google’s Gemini API.
          On the current free-tier API, Google may use submitted content to improve
          its models and human reviewers may read inputs. To prevent this, configure
          your own AI key in Settings → AI, or enable Privacy Mode to mask
          financial figures. Google’s{" "}
          <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer">
            privacy policy
          </a>
          {" "}applies. The Gmail integration was retired in December 2026 and is
          no longer active.
        </li>
        <li>
          <strong>Microsoft Clarity</strong> (Microsoft Corp., USA) — session replay and
          heatmap analytics on the web app. Disabled in Privacy Mode. Processes data under
          Microsoft&rsquo;s{" "}
          <a href="https://privacy.microsoft.com" target="_blank" rel="noopener noreferrer">
            privacy policy
          </a>
          .
        </li>
        <li>
          <strong>Telegram</strong> (Telegram FZ-LLC, UAE) — optional push notifications via
          the @Spenmate_bot bot. Used only if you connect Telegram in Settings.
        </li>
        <li>
          <strong>Resend</strong> (Resend Inc., USA) — transactional email delivery (currently
          integrated but not active).
        </li>
        <li>
          <strong>AI providers you configure:</strong> Google Gemini, OpenAI, or Anthropic
          Claude. When you use Spensa, your query and relevant (possibly masked) financial
          context are sent to the provider whose key you configured. Each provider has its own
          data-processing terms.
        </li>
        <li>
          <strong>Vercel</strong> (Vercel Inc., USA) — hosting and serverless functions. Logs
          are retained per Vercel&rsquo;s standard policy.
        </li>
      </ul>

      <h2>4. Data Retention</h2>
      <p>
        Your data is retained for as long as your account is active. Financial data you delete
        is soft-deleted and excluded from all calculations immediately; it is permanently purged
        on a rolling basis. If you delete your account (Settings &rarr; Data &amp; Backup), all
        your data is permanently removed from our systems, including any Gmail connection records
        and Gmail-derived financial data collected while that feature was active.
      </p>
      <p>
        The Gmail integration was retired in December 2026. Settings &rarr; Gmail is no longer
        available. If you previously connected Gmail, your OAuth connection record and any
        previously extracted email and financial records remain in our database until your account
        is deleted. Revoking your authorisation via your Google Account (
        <a href="https://myaccount.google.com/permissions" target="_blank" rel="noopener noreferrer">
          myaccount.google.com/permissions
        </a>
        ) invalidates your OAuth token at Google&rsquo;s end but does not delete records stored
        in Spenmate&rsquo;s database. To request earlier deletion, contact{" "}
        <strong>hello@spencare.app</strong>.
      </p>
      <p>
        AI provider keys and Telegram credentials are deleted when you remove them from Settings.
      </p>

      <h2>5. Privacy Mode</h2>
      <p>
        Privacy Mode is a toggle in Settings &rarr; Privacy. When active, all financial figures
        (account balances, transaction amounts, budget totals) are masked in the UI and replaced
        with zero values before being sent to any AI provider. Privacy Mode is enforced at the
        server, not just the display layer. Analytics (Microsoft Clarity) are also suspended
        while Privacy Mode is on.
      </p>

      <h2>6. Your Rights and Controls</h2>
      <ul>
        <li>
          <strong>Access and export:</strong> you can download all your data in JSON format
          from Settings &rarr; Data &amp; Backup.
        </li>
        <li>
          <strong>Correction:</strong> edit any financial data, profile, or settings at any
          time within the app.
        </li>
        <li>
          <strong>Deletion — account:</strong> Settings &rarr; Data &amp; Backup &rarr; Delete
          Account permanently deletes your account and all associated data.
        </li>
        <li>
          <strong>Revoke Gmail access:</strong> Settings &rarr; Gmail no longer exists. To
          revoke OAuth authorisation, visit your Google Account at{" "}
          <a href="https://myaccount.google.com/permissions" target="_blank" rel="noopener noreferrer">
            myaccount.google.com/permissions
          </a>{" "}
          and remove Spenmate. Note: revoking OAuth access does not delete records already
          stored in Spenmate&rsquo;s database. To request deletion of stored data, contact{" "}
          <strong>hello@spencare.app</strong>.
        </li>
        <li>
          <strong>Remove AI provider key:</strong> Settings &rarr; AI &rarr; remove your key.
        </li>
        <li>
          <strong>Disconnect Telegram:</strong> Settings &rarr; Notifications &rarr; Telegram
          &rarr; Disconnect.
        </li>
        <li>
          <strong>Remove Android notification access:</strong> the notification-capture
          feature has been retired. If you previously installed the Spenmate Android app,
          uninstall it and remove its notification-listener permission in Android Settings
          &rarr; Apps &rarr; Special app access &rarr; Notification access &rarr; Spenmate.
        </li>
        <li>
          <strong>Disable analytics:</strong> enable Privacy Mode in Settings &rarr; Privacy.
        </li>
      </ul>

      <h2>7. Security</h2>
      <p>
        All data in transit is encrypted via TLS. Sensitive secrets stored at rest (TOTP
        secrets, AI provider keys, Gmail tokens, notification channel credentials) are
        encrypted using AES-256-GCM. Passwords are managed by Supabase Auth and are never
        stored in plain text. Row-level security (RLS) is enforced at the database level so
        that no query can return another user&rsquo;s data.
      </p>

      <h2>8. Children</h2>
      <p>
        Spenmate is not directed at individuals under 18. We do not knowingly collect data from
        anyone under 18. If you believe an underage person has provided us with personal data, please contact us.
      </p>

      <h2>9. Changes to This Policy</h2>
      <p>
        We may update this policy. Material changes will be announced in-app or by email. The
        &ldquo;Last updated&rdquo; date at the top of this page indicates when the policy was
        last revised.
      </p>

      <h2>10. Contact</h2>
      <p>
        Questions or requests regarding your data: <strong>hello@spencare.app</strong>
      </p>
    </>
  );
}
