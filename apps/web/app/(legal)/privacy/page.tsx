import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Privacy Policy — Spenmate",
  alternates: { canonical: "/privacy" },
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
          bills, and categories. All of this is data you type or import &mdash; we never
          connect to your bank.
        </li>
        <li>
          <strong>Uploaded files:</strong> CSV transaction imports and plan attachments are
          stored in Supabase Storage under your account and are not accessible to anyone else.
        </li>
        <li>
          <strong>Gmail connection metadata and credential (optional):</strong> if you
          connect Gmail via Settings &rarr; Integrations, we store your Gmail connection
          metadata and an encrypted OAuth refresh token. When the Gmail email-sync feature is
          active, we will also extract and store financial data from bank and payment alert
          emails; raw email bodies and attachment content are never retained. See Section 2
          (Gmail Integration) for full detail.
        </li>
        <li>
          <strong>AI provider keys (optional):</strong> if you configure an AI provider (Google
          Gemini, OpenAI, or Anthropic Claude), we store your API key encrypted at rest using
          AES-256-GCM. Your key is used only on your behalf to power Spensa, the in-app AI
          assistant. We have no platform-wide AI key &mdash; your key is yours.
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

      <h2>2. Gmail Integration</h2>
      <p>
        The Gmail integration is optional. You choose whether to connect it in Settings &rarr;
        Integrations. Connecting Gmail authorises Spenmate to access your Google account using
        the OAuth 2.0 authorisation flow with the{" "}
        <code>gmail.readonly</code> scope, which grants read-only access to your Gmail
        messages. We do not send, delete, or modify any messages.
      </p>

      <h3>Purpose and scope of access</h3>
      <p>
        The <code>gmail.readonly</code> scope is requested to enable Gmail email sync: reading
        bank and payment-service alert emails and extracting transaction data for your review.
        This scope gives technical read-only access to all messages in your inbox. We will
        process only messages that match a financial alert pattern and discard all others
        without retaining any content.
      </p>

      <h3>Current capability (connection phase)</h3>
      <p>
        As of this release, connecting Gmail establishes a secure OAuth connection: an
        encrypted refresh token is stored and your Google account email is recorded. No Gmail
        messages are read at this stage &mdash; the email sync and transaction-extraction
        feature is currently under active development. You can connect, review, and disconnect
        at any time.
      </p>

      <h3>When email sync is active</h3>
      <p>
        When the email sync feature is live, Spenmate will periodically read your Gmail
        messages to identify bank and payment-service alert emails (transaction notifications
        from your bank, credit card provider, or payment service). We will read message
        headers (sender address, subject line, received date, Gmail message ID) for all
        messages evaluated; for messages that match a financial pattern, we will additionally
        read the message body or PDF attachment to extract financial data. After extraction,
        the raw email body and raw attachment content will not be retained in our systems.
      </p>

      <h3>What we store</h3>
      <p><strong>Currently stored (connection phase):</strong></p>
      <ul>
        <li>
          <strong>Gmail connection metadata:</strong> your Google account email address,
          connection status, and last-sync timestamp.
        </li>
        <li>
          <strong>OAuth refresh token:</strong> encrypted at rest using AES-256-GCM and stored
          server-side only. Spenmate decrypts this credential exclusively to call the Gmail API
          on your behalf. It is never accessible from the browser or included in any application
          response.
        </li>
      </ul>
      <p><strong>When email sync is active (additional data):</strong></p>
      <ul>
        <li>
          <strong>Extracted financial data:</strong> for each identified alert email we will
          store the sender address, subject line, received-at timestamp, Gmail message ID, and
          the financial fields extracted from it &mdash; amount, merchant name, transaction
          date, transaction type, and currency. This data forms a pending review candidate in
          your review queue. Raw email body and PDF attachment content are not stored.
        </li>
      </ul>

      <h3>Review and confirmation</h3>
      <p>
        When email sync is active, extracted data will appear in a review queue. Nothing will
        be added to your Spenmate financial records without your explicit confirmation. You
        will choose what to accept, merge with an existing transaction, or reject. Candidates
        you reject will be deleted from our systems.
      </p>

      <h3>Disconnecting Gmail</h3>
      <p>
        When you disconnect Gmail via Settings &rarr; Integrations &rarr; Disconnect:
      </p>
      <ol>
        <li>
          Spenmate requests revocation of your OAuth token at Google&rsquo;s end. This is a
          best-effort call &mdash; if it fails (for example due to a network error or because
          the token was already invalidated), Spenmate still completes the remaining steps
          below. You can also revoke access independently via your{" "}
          <a href="https://myaccount.google.com/permissions" target="_blank" rel="noopener noreferrer">
            Google Account permissions page
          </a>
          .
        </li>
        <li>Your encrypted refresh token is cleared from our database.</li>
        <li>Pending, unreviewed Gmail candidates are deleted.</li>
        <li>
          Financial transactions you have already confirmed from Gmail data remain in your
          records &mdash; they represent your confirmed financial activity and are retained
          like any other transaction you have entered.
        </li>
      </ol>

      <h2>3. Google User Data</h2>
      <p>
        Spenmate&rsquo;s use of information received from Google APIs adheres to the{" "}
        <a
          href="https://developers.google.com/terms/api-services-user-data-policy"
          target="_blank"
          rel="noopener noreferrer"
        >
          Google API Services User Data Policy
        </a>
        , including the Limited Use requirements.
      </p>
      <ul>
        <li>
          <strong>Limited Use:</strong> Gmail data, and data derived from it, is used only to
          provide user-facing features of Spenmate: (a) the Gmail financial-email review
          feature described in Section 2 (current phase: connection lifecycle only; email sync
          is not yet active), and (b) when email sync is active, Spensa AI financial
          assistance in cases where your financial records include transactions you have
          confirmed from Gmail candidates. Both uses are explicitly disclosed here and are
          limited to providing the Spenmate service to you. We do not use Gmail data or data
          derived from it for advertising, profiling, or any purpose unrelated to providing
          Spenmate to you.
        </li>
        <li>
          <strong>No advertising:</strong> we do not use Gmail data to serve you advertising,
          inside or outside Spenmate.
        </li>
        <li>
          <strong>No sale:</strong> we do not sell your Gmail data or any information derived
          from it to any third party.
        </li>
        <li>
          <strong>Third-party disclosure:</strong> raw Gmail message content is never shared
          with any third party. Data derived from Gmail remains subject to Limited Use
          requirements. When email sync is active and you have confirmed transactions from
          Gmail candidates into your financial records, those confirmed transactions may be
          included in Spensa&rsquo;s context (as structured financial data: amount, merchant
          name, date &mdash; never as raw email content) when you use Spensa&rsquo;s
          financial assistance features. This is an explicitly disclosed use; when email sync
          is active, your simultaneous use of Gmail and Spensa, in context of this policy,
          establishes your consent to this transfer. Your Gmail credentials are never shared
          with any third party. See Section 5 (Third-Party Services).
        </li>
        <li>
          <strong>Human access:</strong> Spenmate employees and contractors do not read your
          Gmail messages. Only the extracted financial candidate data you can see in the
          application, as described in Section 2, is accessible within our systems.
        </li>
      </ul>

      <h2>4. How We Use Your Data</h2>
      <ul>
        <li>To provide and operate the Spenmate service.</li>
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

      <h2>5. Third-Party Services</h2>
      <p>We use the following third-party services. Each processes data only as described:</p>
      <ul>
        <li>
          <strong>Supabase</strong> (Supabase Inc., USA) &mdash; database, authentication, and
          file storage. All data is stored in the ap-southeast-2 (Sydney) region. Supabase
          processes data under its own{" "}
          <a href="https://supabase.com/privacy" target="_blank" rel="noopener noreferrer">
            privacy policy
          </a>
          .
        </li>
        <li>
          <strong>Google</strong> (Alphabet Inc., USA) &mdash; optional social sign-in
          (&ldquo;Sign in with Google&rdquo;) and optional Gmail integration. When you connect
          Gmail, your OAuth refresh token is transmitted to Google&rsquo;s token endpoint
          during the initial authorisation and during revocation. See Sections 2 and 3 for data
          handling detail.
        </li>
        <li>
          <strong>Microsoft Clarity</strong> (Microsoft Corp., USA) &mdash; session replay and
          heatmap analytics on the web app. Disabled in Privacy Mode. Processes data under
          Microsoft&rsquo;s{" "}
          <a href="https://privacy.microsoft.com" target="_blank" rel="noopener noreferrer">
            privacy policy
          </a>
          .
        </li>
        <li>
          <strong>Telegram</strong> (Telegram FZ-LLC, UAE) &mdash; optional push notifications
          through Telegram. Used only if you connect Telegram in Settings.
        </li>
        <li>
          <strong>Resend</strong> (Resend Inc., USA) &mdash; transactional email delivery
          (currently integrated but not active).
        </li>
        <li>
          <strong>AI providers you configure:</strong> Google Gemini, OpenAI, or Anthropic
          Claude. When you use Spensa, your query and relevant (possibly masked) financial
          context are sent to the provider whose key you configured; this financial context
          may include data derived from Gmail (confirmed transactions), as disclosed in
          Section 3. Each provider has its own data-processing terms. We do not use your AI
          provider key for any purpose other than powering Spensa on your behalf.
        </li>
        <li>
          <strong>Vercel</strong> (Vercel Inc., USA) &mdash; hosting and serverless functions.
          Logs are retained per Vercel&rsquo;s standard policy.
        </li>
      </ul>

      <h2>6. Privacy Mode</h2>
      <p>
        Privacy Mode is a toggle in Settings &rarr; Privacy. When active, all financial figures
        (account balances, transaction amounts, budget totals) are masked in the UI and replaced
        with zero values before being sent to any AI provider. Privacy Mode is enforced at the
        server, not just the display layer. Analytics (Microsoft Clarity) are also suspended
        while Privacy Mode is on.
      </p>

      <h2>7. Data Retention</h2>
      <p>
        Your data is retained for as long as your account is active. Financial data you delete
        is soft-deleted and excluded from all calculations immediately; it is permanently purged
        on a rolling basis. If you delete your account (Settings &rarr; Data &amp; Backup), all
        your data is permanently removed from our systems, including any Gmail connection records,
        pending Gmail candidates, and financial transactions that originated from confirmed Gmail
        data.
      </p>
      <p>
        AI provider keys and Telegram credentials are deleted when you remove them from Settings.
      </p>
      <p>
        Revoking your Gmail authorisation directly via your Google Account (
        <a href="https://myaccount.google.com/permissions" target="_blank" rel="noopener noreferrer">
          myaccount.google.com/permissions
        </a>
        ) invalidates your OAuth token at Google&rsquo;s end but does not delete records already
        stored in our database. Use the disconnect flow in Settings &rarr; Integrations to also
        delete your stored credentials and pending candidates. To request deletion of remaining
        data, contact us using the details in Section 12 (Contact).
      </p>

      <h2>8. Security</h2>
      <p>
        All data in transit is encrypted via TLS. Sensitive secrets stored at rest (TOTP
        secrets, AI provider keys, Gmail OAuth tokens, notification channel credentials) are
        encrypted using AES-256-GCM. Passwords are managed by Supabase Auth and are never
        stored in plain text. Row-level security (RLS) is enforced at the database level so
        that no query can return another user&rsquo;s data. Gmail OAuth credentials are
        additionally restricted at the database column level so that only the server-side
        credential service can read the encrypted token &mdash; authenticated browser sessions
        cannot access it even with direct database queries.
      </p>

      <h2>9. Your Rights and Controls</h2>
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
          <strong>Deletion &mdash; account:</strong> Settings &rarr; Data &amp; Backup &rarr;
          Delete Account permanently deletes your account and all associated data.
        </li>
        <li>
          <strong>Disconnect Gmail:</strong> Settings &rarr; Integrations &rarr; Disconnect
          revokes your OAuth token at Google, deletes your stored credentials, and purges
          unreviewed candidates. See Section 2 (Gmail Integration) for full detail.
        </li>
        <li>
          <strong>Revoke Gmail access at Google:</strong> you can also revoke OAuth
          authorisation directly via your Google Account at{" "}
          <a href="https://myaccount.google.com/permissions" target="_blank" rel="noopener noreferrer">
            myaccount.google.com/permissions
          </a>
          . Note: revoking at Google does not delete records already stored in our database.
          Use Settings &rarr; Integrations to fully disconnect, or contact us using the details
          in Section 12 (Contact) to request deletion.
        </li>
        <li>
          <strong>Remove AI provider key:</strong> Settings &rarr; AI &rarr; remove your key.
        </li>
        <li>
          <strong>Disconnect Telegram:</strong> Settings &rarr; Notifications &rarr; Telegram
          &rarr; Disconnect.
        </li>
        <li>
          <strong>Disable analytics:</strong> enable Privacy Mode in Settings &rarr; Privacy.
        </li>
      </ul>

      <h2>10. Children</h2>
      <p>
        Spenmate is not directed at children under 13. We do not knowingly collect data from
        children. If you believe a child has provided us with personal data, please contact us.
      </p>

      <h2>11. Changes to This Policy</h2>
      <p>
        We may update this policy. Material changes will be announced in-app or by email. The
        &ldquo;Last updated&rdquo; date at the top of this page indicates when the policy was
        last revised.
      </p>

      <h2>12. Contact</h2>
      <p>
        Questions or requests regarding your data:{" "}
        <strong>santhosh@spenmate.com</strong>
      </p>
    </>
  );
}
