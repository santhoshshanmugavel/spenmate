import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Terms of Service — Spenmate",
  alternates: { canonical: "/terms" },
};

export default function TermsPage() {
  return (
    <>
      <h1>Terms of Service</h1>
      <p className="text-muted-foreground">Last updated: 20 December 2026</p>

      <p>
        By creating an account or using Spenmate, you agree to these Terms of Service
        (&ldquo;Terms&rdquo;). Please read them carefully.
      </p>

      <h2>1. The Service</h2>
      <p>
        Spenmate is a personal finance management application that helps you track spending,
        manage accounts, plan budgets, and work toward savings goals. All financial data is
        entered or imported manually — Spenmate does not connect to any bank or financial
        institution on your behalf.
      </p>
      <p>
        Spenmate is a single-tenant application. Each account holds one user&rsquo;s data.
        There is no shared ledger and no multi-user access.
      </p>

      <h2>2. Eligibility</h2>
      <p>
        You must be at least 18 years old to use Spenmate. By creating an account you
        represent that you are at least 18 and that you have the authority to enter into
        these Terms.
      </p>

      <h2>3. Your Account</h2>
      <p>
        You are responsible for keeping your password and two-factor authentication credentials
        confidential. Notify us immediately using the details in Section 14 (Contact) if you
        suspect unauthorised access to your account.
      </p>
      <p>
        You may not share your account credentials with anyone else or allow others to access
        your account on your behalf.
      </p>

      <h2>4. Acceptable Use</h2>
      <p>You agree not to:</p>
      <ul>
        <li>Use Spenmate for any unlawful purpose or in violation of any applicable law.</li>
        <li>Attempt to access another user&rsquo;s data.</li>
        <li>Reverse-engineer, decompile, or disassemble any part of the service.</li>
        <li>
          Use automated tools to scrape, crawl, or access the service at scale without
          our written permission.
        </li>
        <li>Transmit malware, viruses, or other harmful code.</li>
        <li>Attempt to overload or disrupt the service.</li>
      </ul>

      <h2>5. Your Data</h2>
      <p>
        You own all financial data you enter into Spenmate. We do not claim any ownership
        over it. You can export all your data at any time from Settings &rarr; Data &amp;
        Backup, and you can permanently delete your account and all associated data from
        the same screen.
      </p>
      <p>
        By using Spenmate you grant us a limited licence to store and process your data
        solely to operate the service as described in our Privacy Policy.
      </p>

      <h2>6. AI Assistant (Spensa)</h2>
      <p>
        Spensa is an AI assistant that answers questions about your financial data and
        can propose write actions (such as adding a transaction) for you to review and
        confirm. Spensa does not automatically execute financial changes — all proposed
        changes require your explicit confirmation before they are applied.
      </p>
      <p>
        Spensa uses the AI provider API key you supply in Settings &rarr; AI. You are
        responsible for complying with your AI provider&rsquo;s terms when using that key
        through Spenmate. Spensa&rsquo;s responses are for informational purposes only and
        do not constitute financial advice.
      </p>
      <p>
        <strong>Spenmate is not a licensed financial adviser.</strong> Nothing in the
        application, including Spensa&rsquo;s responses, should be treated as personalised
        financial, investment, tax, or legal advice.
      </p>

      <h2>7. Gmail Integration</h2>
      <p>
        Spenmate offers an optional Gmail integration that you can connect via Settings &rarr;
        Integrations. By connecting Gmail, you authorise Spenmate to access your Google account
        using OAuth 2.0 with the <code>gmail.readonly</code> scope (read-only access to your
        Gmail messages) and the <code>openid</code> and <code>email</code> scopes used to
        identify the Google account you connected. We do not send, delete, or modify any Gmail
        messages, and we do not read or process email attachments.
      </p>
      <p>
        The integration is currently in its connection phase: Spenmate stores an encrypted
        OAuth refresh token and connection metadata, and email sync is not enabled. We do not
        read Gmail message content in this release.
      </p>
      <p>
        If email sync is enabled in a future release, Spenmate will identify bank and payment
        alert emails and stage extracted transaction details for your review. Nothing will be
        added to your financial records without your explicit confirmation. Rejected
        candidates are retained for audit unless you request their deletion.
      </p>
      <p>
        You may disconnect Gmail at any time from Settings &rarr; Integrations. Disconnection
        requests revocation of your OAuth token at Google (best-effort), clears your stored
        credentials, and deletes pending unreviewed candidates. Your Gmail connection record is
        retained for audit unless you request deletion, and financial transactions you have
        already confirmed from Gmail data remain in your records. See the Privacy Policy at{" "}
        <a href="/privacy" target="_blank" rel="noopener noreferrer">
          spenmate.com/privacy
        </a>{" "}
        for full detail on data collection, storage, retention, deletion, and your rights.
      </p>
      <p>
        You may also revoke Spenmate&rsquo;s Gmail access at any time via your Google Account
        at{" "}
        <a href="https://myaccount.google.com/permissions" target="_blank" rel="noopener noreferrer">
          myaccount.google.com/permissions
        </a>
        . Revoking at Google does not delete records already stored in our database; use
        Settings &rarr; Integrations to fully disconnect, or contact us using the details in
        Section 14 (Contact).
      </p>

      <h2>8. No Warranties</h2>
      <p>
        Spenmate is provided &ldquo;as is&rdquo; and &ldquo;as available&rdquo; without
        warranties of any kind, express or implied, including but not limited to warranties
        of merchantability, fitness for a particular purpose, or non-infringement. We do
        not guarantee that the service will be uninterrupted, error-free, or that financial
        calculations will be free of errors.
      </p>
      <p>
        You are solely responsible for verifying the accuracy of data you enter and
        calculations displayed. Spenmate is a tool to help you track your finances — it
        does not replace professional financial advice or accounting.
      </p>

      <h2>9. Limitation of Liability</h2>
      <p>
        To the fullest extent permitted by applicable law, Spenmate and its operators shall
        not be liable for any indirect, incidental, special, consequential, or exemplary
        damages, including loss of data, revenue, or financial losses, arising from your
        use of or inability to use the service.
      </p>

      <h2>10. Changes to the Service</h2>
      <p>
        We may add, change, or discontinue features of the service at any time. We will
        provide reasonable notice of material changes where possible.
      </p>

      <h2>11. Changes to These Terms</h2>
      <p>
        We may update these Terms. If we make material changes, we will notify you by
        email or in-app before the changes take effect. Continued use of the service after
        changes become effective constitutes acceptance of the updated Terms. The
        &ldquo;Last updated&rdquo; date at the top of this page reflects the most recent
        revision.
      </p>

      <h2>12. Termination</h2>
      <p>
        You may stop using Spenmate at any time. You can permanently delete your account
        and all data in Settings &rarr; Data &amp; Backup. We reserve the right to suspend
        or terminate accounts that violate these Terms.
      </p>

      <h2>13. Governing Law</h2>
      <p>
        These Terms are governed by the laws of the jurisdiction in which the service
        operator is based, without regard to conflict-of-law principles.
      </p>

      <h2>14. Contact</h2>
      <p>
        Questions about these Terms: <strong>santhosh@spenmate.com</strong>
      </p>
    </>
  );
}
