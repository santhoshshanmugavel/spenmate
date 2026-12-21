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
}

export function SpensaAiConsentCard({ consentAt, consentVersion, currentVersion }: Props) {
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
            Consent required
          </Badge>
        )}
      </CardHeader>
      <CardContent className="space-y-4 text-sm text-muted-foreground">
        {hasConsent ? (
          <>
            <p>
              You&apos;ve allowed Spensa to process financial data that may include aggregate
              figures from Gmail-imported transactions. Spensa never sees individual email
              content — only spending totals, Net Worth, and budget summaries.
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
        ) : (
          <>
            <p>
              <strong className="text-foreground">What Spensa sees:</strong> aggregate spending
              totals, Safe-to-Spend, Net Worth, and budget usage. These figures may include
              transactions created from your Gmail.
            </p>
            <p>
              <strong className="text-foreground">What Spensa never sees:</strong> email subjects,
              message bodies, sender addresses, or any raw Gmail content. Individual transaction
              records from Gmail are excluded from Spensa&apos;s tools regardless of this setting.
            </p>
            <p>
              Your AI provider key is stored encrypted on our servers and is used only for your
              own requests. Granting consent here does not change Gmail access, encryption, or
              data retention.
            </p>
            <p className="text-xs">
              This consent is separate from Gmail connection and from your general privacy
              settings. You can revoke it at any time from this page.
            </p>
            <Button
              size="sm"
              onClick={handleGrant}
              disabled={isPending}
              aria-label="Grant Spensa consent to process Gmail-derived financial data"
            >
              {isPending ? "Granting…" : "Grant consent"}
            </Button>
          </>
        )}
      </CardContent>
    </Card>
  );
}
