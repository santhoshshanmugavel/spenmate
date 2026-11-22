"use client";

import { useState } from "react";
import { PiggyBank, Pause, Play, Plus } from "lucide-react";
import { Money as DomainMoney } from "@spencare/domain-core";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/spencare/empty-state";
import { Money } from "@/components/spencare/money";
import type { SmartSaveOverview as SmartSaveOverviewData, SmartSaveCurrencyView } from "@spencare/domain-application";
import { ActivateSheet } from "./activate-sheet";
import { pauseSmartSave, resumeSmartSave } from "./actions";

interface SmartSaveOverviewProps {
  overview: SmartSaveOverviewData;
  masked: boolean;
  defaultCurrency: string;
}

export function SmartSaveOverview({ overview, masked, defaultCurrency }: SmartSaveOverviewProps) {
  const [activateOpen, setActivateOpen] = useState(false);

  if (!overview.isActivated) {
    return (
      <>
        <EmptyState
          icon={<PiggyBank className="size-10 text-muted-foreground" />}
          title="Start saving automatically"
          description="Smart Save sets aside a small amount on every expense — virtually, without touching your bank balance."
          action={{
            label: "Set up Smart Save",
            onClick: () => setActivateOpen(true),
          }}
        />
        <ActivateSheet
          open={activateOpen}
          onOpenChange={setActivateOpen}
          currency={defaultCurrency}
        />
      </>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Smart Save</h1>
          <p className="text-sm text-muted-foreground">Your automatic micro-savings pool</p>
        </div>
        <Button variant="outline" size="sm" onClick={() => setActivateOpen(true)}>
          <Plus className="size-4 mr-1" /> Add currency
        </Button>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        {overview.currencies.map((cv) => (
          <CurrencyCard key={cv.currency} cv={cv} masked={masked} />
        ))}
      </div>

      {overview.recentActivity.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Recent activity</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <ul className="divide-y divide-border">
              {overview.recentActivity.map((a) => (
                <li key={a.id} className="flex items-center justify-between px-6 py-3">
                  <div>
                    <p className="text-sm text-foreground">{a.currency} contribution</p>
                    <p className="text-xs text-muted-foreground">
                      {new Date(a.created_at).toLocaleDateString()}
                    </p>
                  </div>
                  <Money
                    value={DomainMoney.fromMinorUnits(BigInt(a.contribution_minor), a.currency)}
                    masked={masked}
                    tone="positive"
                    size="numeric"
                  />
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      <ActivateSheet
        open={activateOpen}
        onOpenChange={setActivateOpen}
        currency={defaultCurrency}
      />
    </div>
  );
}

function CurrencyCard({ cv, masked }: { cv: SmartSaveCurrencyView; masked: boolean }) {
  const [isPending, setIsPending] = useState(false);

  async function handleToggle() {
    setIsPending(true);
    try {
      if (cv.isEnabled) {
        await pauseSmartSave(cv.currency);
      } else {
        await resumeSmartSave(cv.currency);
      }
    } finally {
      setIsPending(false);
    }
  }

  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between">
          <CardTitle className="text-base">{cv.currency}</CardTitle>
          <Badge variant={cv.isEnabled ? "default" : "secondary"}>
            {cv.isEnabled ? "Active" : "Paused"}
          </Badge>
        </div>
        <CardDescription>Smart Save pool</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div>
          <p className="text-xs text-muted-foreground mb-1">Reserved</p>
          <Money
            value={DomainMoney.fromMinorUnits(BigInt(cv.confirmedMinor), cv.currency)}
            masked={masked}
            size="hero"
            tone="positive"
          />
        </div>
        {cv.pendingCcMinor > 0 && (
          <div>
            <p className="text-xs text-muted-foreground mb-1">Pending (credit card)</p>
            <Money
              value={DomainMoney.fromMinorUnits(BigInt(cv.pendingCcMinor), cv.currency)}
              masked={masked}
              size="body"
              tone="neutral"
            />
          </div>
        )}
        <Button
          variant="outline"
          size="sm"
          className="w-full"
          onClick={handleToggle}
          disabled={isPending}
        >
          {cv.isEnabled ? (
            <><Pause className="size-4 mr-1" /> Pause</>
          ) : (
            <><Play className="size-4 mr-1" /> Resume</>
          )}
        </Button>
      </CardContent>
    </Card>
  );
}
