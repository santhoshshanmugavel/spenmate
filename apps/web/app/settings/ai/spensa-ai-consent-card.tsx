"use client";

import { useState, useTransition } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { grantSpensaAiConsentAction, revokeSpensaAiConsentAction } from "../actions";

interface Props {
  consentAt: string | null;
  consentVersion: string | null;
  currentVersion: string;
  hasGmailDerivedTransactions: boolean;
}

export function SpensaAiConsentCard({
  consentAt,
  consentVersion,
  currentVersion,
  hasGmailDerivedTransactions,
}: Props) {
  const [isPending, startTransition] = useTransition();
  const [localConsentAt, setLocalConsentAt] = useState(consentAt);
  const [localConsentVersion, setLocalConsentVersion] = useState(consentVersion);

  const hasConsent = localConsentAt !== null && localConsentVersion === currentVersion;

  function handleGrant() {
    startTransition(async () => {
      await grantSpensaAiConsentAction();
      setLocalConsentAt(new Date().toISOString());
      setLocalConsentVersion(currentVersion);
    });
  }

  function handleRevoke() {
    startTransition(async () => {
      await revokeSpensaAiConsentAction();
      setLocalConsentAt(null);
      setLocalConsentVersion(null);
    });
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-4">
        <CardTitle className="text-base">Gmail data &amp; Spensa</CardTitle>
        {hasConsent ? (
          <Badge variant="outline" className="text-xs text-green-600 border-green-600">
            Consent granted
          </Badge>
        ) : (
          <Badge variant="outline" className="text-xs text-muted-foreground">
            {hasGmailDerivedTransactions ? "Consent required" : "No active Gmail data"}
          </Badge>
        )}
      </CardHeader>
      <CardContent className="space-y-4 text-sm text-muted-foreground">
        {hasConsent ? (
          <>
            <p>
              You&apos;ve allowed Spensa to include aggregate financial figures that may reflect
              Gmail-imported transactions when it sends context to your configured AI provider
              (Gemini, OpenAI, or Anthropic). For Gmail-imported data, Spensa sees only
              aggregate figures such as spending totals, Safe-to-Spend, Net Worth, and budget
              usage — never individual email content.
            </p>
            <p>
              Connecting your AI provider alone does not grant this consent. This consent covers
              aggregate figures only. Individual Gmail transaction details are always excluded
              from Spensa&apos;s tools, regardless of this setting.
            </p>
            <p>
              Consent granted{" "}
              {localConsentAt
                ? new Date(localConsentAt).toLocaleDateString(undefined, {
                    year: "numeric",
                    month: "long",
                    day: "numeric",
                  })
                : ""}
              .
            </p>
            <p>
              While your account contains transactions created from Gmail, Spensa needs this
              consent to run. Revoking consent pauses Spensa until you grant consent again or
              delete those transactions. Your existing Spensa conversation history is not
              automatically deleted — it follows the same retention and deletion settings as
              all Spensa conversations.
            </p>
            <Button
              variant="outline"
              size="sm"
              onClick={handleRevoke}
              disabled={isPending}
              aria-label="Revoke Spensa consent for Gmail data"
            >
              {isPending ? "Revoking…" : "Revoke consent"}
            </Button>
          </>
        ) : hasGmailDerivedTransactions ? (
          <>
            {localConsentAt !== null && localConsentVersion !== currentVersion ? (
              <p>
                Our Gmail data disclosure has changed. Review this consent and grant it again
                to keep using Spensa.
              </p>
            ) : null}
            <p>
              Your account includes transactions created from Gmail. While they remain, Spensa
              needs your consent before it can run, because the context it sends to your
              configured AI provider (Gemini, OpenAI, or Anthropic — whichever you have set up
              in this page) may include aggregate figures that reflect those transactions.
            </p>
            <p>
              <strong className="text-foreground">After you grant consent, your AI provider receives:</strong>{" "}
              aggregate spending totals, Safe-to-Spend, Net Worth, and budget usage. These
              figures may reflect Gmail-imported transactions.
            </p>
            <p>
              <strong className="text-foreground">What your AI provider never receives:</strong>{" "}
              email subjects, message bodies, sender addresses, or any raw Gmail content.
              Individual Gmail transaction records (amount, merchant, date) are excluded from
              Spensa&apos;s tools regardless of this setting.
            </p>
            <p>
              Connecting your AI provider key alone does not grant this consent. This consent is
              separate from Gmail connection and from your general privacy settings. You can
              revoke it at any time from this page.
            </p>
            <Button
              size="sm"
              onClick={handleGrant}
              disabled={isPending}
              aria-label="Grant Spensa consent to process Gmail-derived financial data"
            >
              {isPending ? "Granting…" : "Grant consent to use Spensa"}
            </Button>
          </>
        ) : (
          <>
            <p>
              You previously granted consent for Spensa to include Gmail-derived aggregate
              figures when sending context to your AI provider. No Gmail-imported transactions
              are currently in your account, so this consent has no active effect.
            </p>
            <p>
              Revoking consent removes the stored consent. If Gmail-imported transactions are
              present when you use Spensa, Spensa will require this consent again before it
              can run. Your existing Spensa conversation history is not automatically deleted —
              it follows the same retention and deletion settings as all Spensa conversations.
            </p>
            <Button
              variant="outline"
              size="sm"
              onClick={handleRevoke}
              disabled={isPending}
              aria-label="Revoke previously granted Spensa consent for Gmail data"
            >
              {isPending ? "Revoking…" : "Revoke consent"}
            </Button>
          </>
        )}
      </CardContent>
    </Card>
  );
}
