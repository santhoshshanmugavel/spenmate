import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Privacy Policy — Spenmate",
  alternates: { canonical: "/privacy" },
};

export default function PrivacyPolicyPage() {
  return (
    <>
      <h1>Privacy Policy</h1>
      <p className="text-muted-foreground">Last updated: 1 January 2027</p>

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
          <strong>Account data:</strong> your email address and a hashed password, or the
          Google sign-in identity handled by our authentication provider if you use
          &ldquo;Sign in with Google&rdquo;.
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
          <strong>Gmail connection (optional):</strong> if you connect Gmail via Settings
          &rarr; Integrations, we store your Google account email address, the OAuth scopes
          you granted, connection and sync status, Gmail&rsquo;s history cursor when sync
          runs, and an encrypted OAuth refresh token. The token is encrypted at rest using
          AES-256-GCM and can be read only by the server-side credential service. Email sync
          is not enabled in this release, so we do not read your Gmail messages. See Section 2
          (Gmail Integration).
        </li>
        <li>
          <strong>AI provider (optional):</strong> Spensa works out of the box using a
          platform-managed Google Gemini key with a daily message limit. If you configure your
          own AI provider key (Google Gemini, OpenAI, or Anthropic Claude) in Settings &rarr;
          AI, we store your key encrypted at rest using AES-256-GCM and use it instead of the
          platform key. Your key is used only on your behalf and is never shared.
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
          Clarity, and your connected Google account email is masked from Clarity capture.
          Analytics are disabled when Privacy Mode is active.
        </li>
      </ul>

      <h2>2. Gmail Integration</h2>
      <p>
        The Gmail integration is optional. You choose whether to connect it in Settings &rarr;
        Integrations. Connecting Gmail authorises Spenmate to access your Google account using
        the OAuth 2.0 authorisation flow with the <code>gmail.readonly</code> scope, which
        grants read-only access to your Gmail messages, together with the <code>openid</code>{" "}
        and <code>email</code> scopes used to identify the Google account you connected. We do
        not send, delete, or modify any messages. The requested scopes are used solely for
        the transaction email review feature described below.
      </p>

      <h3>Purpose and scope of access</h3>
      <p>
        The <code>gmail.readonly</code> scope is requested to enable Gmail email sync: reading
        bank and payment-service alert emails and extracting transaction data for your review.
        This scope gives technical read-only access to all messages in your Gmail account. When
        email sync is active, Spenmate processes only messages that match a financial alert
        pattern and retains no content from non-matching messages. We do not read or process
        email attachments at any stage.
      </p>

      <h3>Current capability (connection phase)</h3>
      <p>
        As of this release, the Gmail integration is in its connection phase. When you connect
        your Gmail account via Settings &rarr; Integrations, Spenmate establishes a secure
        OAuth 2.0 connection: the OAuth refresh token is stored encrypted at rest using
        AES-256-GCM, and your Google account email, OAuth scopes, and connection status are
        recorded. The encrypted token is used only by the server-side credential service to
        refresh access tokens and is never accessible from the browser. You can connect and
        disconnect at any time.
      </p>
      <p>
        Email message sync is not enabled in this release, meaning Spenmate does not read the
        content of your Gmail messages during the connection phase. Message reading will begin
        only when the email sync feature is activated in a future release, as described below.
        This staged approach ensures that Google&rsquo;s data-access verification is complete
        before any Gmail messages are processed.
      </p>

      <h3>When email sync is active</h3>
      <p>
        When the email sync feature is enabled in a future release, Spenmate periodically
        reads your Gmail messages to identify bank and payment-service alert emails
        (transaction notifications from your bank, credit card provider, or payment service).
        Message metadata (sender, subject, received date, Gmail message ID) is read for every
        message evaluated. For messages that match a financial alert pattern, the message text
        is additionally read to extract financial data. After extraction, the raw email body is
        not retained in our systems. Attachments are never read or stored. Sync is bounded: it
        processes a limited number of messages per run. The initial scan covers the inbox only;
        incremental sync follows messages added since the stored history cursor. The lookback
        and coverage are explained before sync is enabled.
      </p>

      <h3>What we store</h3>
      <p><strong>Currently stored (connection phase):</strong></p>
      <ul>
        <li>
          <strong>Gmail connection metadata:</strong> your Google account email address, the
          granted OAuth scopes, connection and sync status, last-sync timestamp and error, and
          Gmail&rsquo;s history cursor when sync runs.
        </li>
        <li>
          <strong>OAuth refresh token:</strong> encrypted at rest using AES-256-GCM and stored
          server-side only. Spenmate decrypts this credential only to call the Gmail API when
          sync runs or to revoke access at Google when you disconnect. It is never accessible
          from the browser or included in any application response.
        </li>
      </ul>
      <p><strong>When email sync is active (additional data):</strong></p>
      <ul>
        <li>
          <strong>Extracted financial data:</strong> for each identified alert email we will
          store the sender domain (not the full sender address), received-at timestamp, Gmail
          message and thread IDs, and the financial fields extracted from it &mdash; amount,
          currency, merchant name, transaction date, event type, payment reference identifiers,
          the last four digits of the payment instrument when stated, and any account balance
          or available-credit snapshot stated in the email &mdash; together with extraction
          confidence and diagnostics. This data forms a pending review candidate in your review
          queue. Raw email subject, body, and attachments are not stored in the candidate
          record.
        </li>
      </ul>

      <h3>Review and confirmation</h3>
      <p>
        When email sync is active, extracted data will appear in a review queue. Nothing will
        be added to your Spenmate financial records without your explicit confirmation. You
        will choose what to accept, edit, merge with an existing transaction, or reject. Rejected
        candidates are retained for audit purposes rather than deleted; you can request their
        deletion using the details in Section 12 (Contact). Pending, unreviewed candidates are
        deleted when you disconnect Gmail. Candidates linked to a confirmed transaction are
        retained while that transaction exists.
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
          Your Gmail connection record (Google account email, timestamps, sync status, and
          history cursor) is retained for audit purposes unless you request its deletion or
          delete your account.
        </li>
        <li>
          Financial transactions you have already confirmed from Gmail data remain in your
          records &mdash; they represent your confirmed financial activity and are retained
          like any other transaction you have entered. Reviewed Gmail candidates linked to
          confirmed transactions are retained while those transactions exist.
        </li>
      </ol>

      <h2>3. Google User Data</h2>
      <p>
        Spenmate&rsquo;s use and transfer to any other app of information received from Google
        APIs adheres to the{" "}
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
          <strong>Limited Use:</strong> We use Google user data, and data derived from it,
          only to provide or improve user-facing features of Spenmate that are prominent in
          the interface: the Gmail connection, the financial-email review, and &mdash; only
          after separate, explicit consent &mdash; aggregate financial figures included in
          Spensa. Gmail message content and individual Gmail-derived transaction records are
          never sent to an AI provider; only aggregate figures that may reflect Gmail-imported
          transactions can be included in Spensa context after that consent (see the AI
          providers item below). We do not use Google user data for any other purpose.
        </li>
        <li>
          <strong>No advertising:</strong> we do not use Google user data to serve you
          advertising, inside or outside Spenmate.
        </li>
        <li>
          <strong>No sale:</strong> we do not sell Google user data or any information derived
          from it to any third party.
        </li>
        <li>
          <strong>No AI/ML training:</strong> we do not use Google user data, or data derived
          from it, to develop, improve, or train generalized AI or machine-learning models.
          This applies to Gmail content and to the financial fields extracted from it.
        </li>
        <li>
          <strong>AI providers:</strong> Gmail message content (subjects, bodies, senders and
          attachments) and extracted Gmail candidate data are never sent to an AI provider. If
          your records contain transactions created from Gmail candidates, Spensa requires
          your separate, explicit consent, given in Settings &rarr; AI; without current
          consent Spensa does not run while such transactions exist. With that consent,
          Spensa may include aggregate financial figures that may reflect Gmail-imported
          transactions (for example Safe-to-Spend, Net Worth, spending totals and budget
          usage) in the context sent to your configured AI provider. Individual Gmail-derived
          transaction records remain excluded from Spensa&rsquo;s transaction search and
          transaction-detail tools regardless of that consent. You can revoke consent at any
          time; revoking pauses Spensa until you grant consent again or remove those
          transactions, and it does not delete existing Spensa conversation history, which
          follows the retention and deletion settings described in this policy. Connecting
          Gmail, configuring an AI provider key, or using Spensa is not consent.
        </li>
        <li>
          <strong>Third-party disclosure:</strong> we do not transfer Google user data to third
          parties except as necessary to provide Spenmate, as described in Section 5
          (Third-Party Services), or as required by law. Our service providers are bound by
          confidentiality and security obligations and may not use Google user data for their
          own purposes. We never share Gmail credentials with any third party.
        </li>
        <li>
          <strong>No credit or lending use:</strong> we do not use Google user data to determine
          creditworthiness or for lending purposes.
        </li>
        <li>
          <strong>Human access:</strong> Spenmate employees and contractors do not read your
          Gmail messages. Only the extracted financial candidate data stored by the
          application, as described in Section 2, is accessible within our systems. Automated
          processing by our infrastructure providers is not human access.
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
          To power Spensa, the AI assistant. Spensa reads your financial data to answer
          questions and suggest actions. When you have configured your own AI provider key,
          Spensa uses it; when you have not, Spensa uses a platform-managed Google Gemini key
          (see &ldquo;Third-Party Services&rdquo; below). In both cases, your query and
          relevant financial context are sent to the AI provider. Gmail message content is
          never provided to Spensa or any AI provider; aggregate figures that may reflect
          Gmail-imported transactions are included only after separate, explicit consent in
          Settings &rarr; AI. When Privacy Mode is active, all financial figures are masked
          before Spensa or any AI provider sees them.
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
          Gmail, Google returns your OAuth refresh token to Spenmate. Spenmate sends that token
          to Google to refresh access tokens while sync runs, and to Google&rsquo;s revocation
          endpoint when you disconnect. See Sections 2 and 3 for data handling detail.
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
          <strong>AI providers:</strong> When you use Spensa, your query and relevant
          (possibly masked) financial context are sent to an AI provider. By default this is
          Google Gemini using a platform key held by Spenmate; if you configure your own key
          in Settings &rarr; AI, your key is used instead. No Gmail message content or
          individually extracted Gmail candidate record is sent to these providers; with your
          separate, explicit consent, aggregate financial figures that may reflect
          Gmail-imported transactions can be. See Section 3 for the commitment covering
          Gmail-derived data. Each provider has its own data-processing terms. When using the
          platform-managed Gemini key, queries are processed under Google&apos;s standard
          Gemini API terms. We do not use your AI provider key for any purpose other than
          powering Spensa on your behalf.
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
        your data is permanently removed from our systems, including your Gmail connection
        record, Gmail candidates, and financial transactions that originated from confirmed
        Gmail data.
      </p>
      <p>
        Gmail data has its own lifecycle: the encrypted refresh token is kept until you
        disconnect Gmail; pending unreviewed candidates are deleted on disconnect; the Gmail
        connection record and reviewed candidates are kept until you delete your account
        (reviewed candidates linked to confirmed transactions are kept while those
        transactions exist). We never retain raw email bodies or attachments.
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
        that a query made with your session cannot return another user&rsquo;s data. Gmail
        OAuth credentials are additionally restricted at the database grant level so that only
        the server-side credential service can read the encrypted token &mdash; authenticated
        browser sessions cannot access it even with direct database queries.
      </p>

      <h2>9. Your Rights and Controls</h2>
      <ul>
        <li>
          <strong>Access and export:</strong> you can download your financial records
          (profile, accounts, transactions, budgets, goals, goal contribution plans, bills,
          and AI conversations) in JSON format from Settings &rarr; Data &amp; Backup. Gmail
          connection data and Gmail candidates are not included in that export; you can view
          your connection status in Settings &rarr; Integrations and request a copy of
          Gmail-related data using the details in Section 12 (Contact).
        </li>
        <li>
          <strong>Correction:</strong> edit any financial data, profile, or settings at any
          time within the app.
        </li>
        <li>
          <strong>Deletion &mdash; account:</strong> Settings &rarr; Data &amp; Backup &rarr;
          Delete Account permanently deletes your account and all associated data, including
          Gmail connection records and Gmail candidates.
        </li>
        <li>
          <strong>Disconnect Gmail:</strong> Settings &rarr; Integrations &rarr; Disconnect
          revokes your OAuth token at Google (best-effort), deletes your stored credentials,
          and purges unreviewed candidates. See Section 2 (Gmail Integration) for full detail.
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
          <strong>Gmail-derived transactions and Spensa:</strong> Spensa includes aggregate
          figures that may reflect Gmail-imported transactions only after separate, explicit
          consent granted in Settings &rarr; AI. Without current consent, Spensa will not run
          while your records contain such transactions. You can grant or revoke that consent
          at any time from Settings &rarr; AI; revoking pauses Spensa until you grant consent
          again or remove those transactions, and does not delete existing Spensa
          conversation history. Deleting a Gmail-derived transaction from Cash Flow removes
          that transaction from your records (and from any figure it would otherwise affect).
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
        Spenmate is not directed at individuals under 18. We do not knowingly collect data from
        anyone under 18. If you believe an underage person has provided us with personal data,
        please contact us.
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
