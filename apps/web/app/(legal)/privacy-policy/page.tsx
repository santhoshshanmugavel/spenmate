import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Privacy Policy — Spencare",
};

export default function PrivacyPolicyPage() {
  return (
    <>
      <h1>Privacy Policy</h1>
      <p className="text-muted-foreground">Last updated: November 2026</p>

      <p>
        Spencare (&ldquo;we&rdquo;, &ldquo;us&rdquo;, &ldquo;our&rdquo;) is a personal finance
        management application. This policy describes what data we collect, how we use it, and
        your rights over it. Spencare is a single-tenant app: your financial data is yours and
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
          <strong>Device notification text (Android):</strong> if you install the Spencare
          Android app and grant the notification listener permission, our app reads
          notification alerts sent by your banking apps in the notification shade — not your
          SMS inbox. We use this text to suggest transactions for you to review and accept.
          We do not read notifications from non-financial apps and we do not access your SMS
          messages.
        </li>
        <li>
          <strong>Gmail transaction emails (optional):</strong> if you connect your Gmail
          account, we request the <code>gmail.readonly</code> scope and scan recent emails
          for financial transaction confirmations. Email content is used only for transaction
          extraction and is not stored after processing. OAuth tokens are encrypted at rest.
        </li>
        <li>
          <strong>AI provider keys (optional):</strong> if you configure an AI provider (Google
          Gemini, OpenAI, or Anthropic Claude), we store your API key encrypted at rest using
          AES-256-GCM. Your key is used only on your behalf to power Spensa, the in-app AI
          assistant. We have no platform-wide AI key — your key is yours.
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
        <li>To provide and operate the Spencare service.</li>
        <li>To deliver in-app, Telegram, and email notifications you opt into.</li>
        <li>
          To send a daily financial summary at your configured local time (you can disable
          this in Settings &rarr; Notifications).
        </li>
        <li>
          To power Spensa, the AI assistant, using the AI provider key you supply. Spensa
          reads your financial data to answer questions and suggest actions. When Privacy Mode
          is active, all financial figures are masked before Spensa or any AI provider sees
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
          <strong>Google</strong> (Alphabet Inc., USA) — optional social sign-in (Google
          OAuth) and optional Gmail transaction scanning (gmail.readonly scope only).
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
          the @Spencare_bot bot. Used only if you connect Telegram in Settings.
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
        your data is permanently removed from our systems. Gmail connection tokens are deleted
        when you disconnect Gmail. AI provider keys and Telegram credentials are deleted when
        you remove them from Settings.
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
          <strong>Revoke Gmail access:</strong> Settings &rarr; Gmail &rarr; Disconnect. You
          can also revoke access in your Google account&rsquo;s security settings.
        </li>
        <li>
          <strong>Remove AI provider key:</strong> Settings &rarr; AI &rarr; remove your key.
        </li>
        <li>
          <strong>Disconnect Telegram:</strong> Settings &rarr; Notifications &rarr; Telegram
          &rarr; Disconnect.
        </li>
        <li>
          <strong>Revoke notification listener (Android):</strong> Android Settings &rarr;
          Apps &rarr; Special app access &rarr; Notification access &rarr; Spencare.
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
        Spencare is not directed at children under 13. We do not knowingly collect data from
        children. If you believe a child has provided us with personal data, please contact us.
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
