"use client";

import { useState } from "react";
import Link from "next/link";
import { PiggyBank, ArrowUpRight, Settings, Pause, Play, ChevronRight } from "lucide-react";
import { Money as DomainMoney } from "@spencare/domain-core";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/spencare/empty-state";
import { Money } from "@/components/spencare/money";
import { ListRow } from "@/components/spencare/list-row";
import { cn } from "@/lib/utils";
import type { SmartSaveOverview as SmartSaveOverviewData, SmartSaveCurrencyView, SmartSaveActivityRow } from "@spencare/domain-application";
import { ActivateSheet } from "./activate-sheet";
import { pauseSmartSave, resumeSmartSave } from "./actions";
import { format, parseISO } from "date-fns";

interface Props {
  overview: SmartSaveOverviewData;
  masked: boolean;
  defaultCurrency: string;
}

export function SmartSaveOverview({ overview, masked, defaultCurrency }: Props) {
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
        <ActivateSheet open={activateOpen} onOpenChange={setActivateOpen} currency={defaultCurrency} />
      </>
    );
  }

  return (
    <div className="space-y-8">
      {overview.currencies.map((cv) => (
        <CurrencySection key={cv.currency} cv={cv} masked={masked} />
      ))}

      {overview.recentActivity.length > 0 && (
        <RecentActivitySection activity={overview.recentActivity} masked={masked} />
      )}

      <div className="flex flex-wrap gap-3">
        <Button asChild variant="outline" size="sm">
          <Link href="/smart-save/activity">
            View full activity <ChevronRight className="size-3.5 ml-1" />
          </Link>
        </Button>
        <Button asChild variant="outline" size="sm">
          <Link href="/settings/smart-save">
            <Settings className="size-3.5 mr-1" /> Manage settings
          </Link>
        </Button>
      </div>

      <ActivateSheet open={activateOpen} onOpenChange={setActivateOpen} currency={defaultCurrency} />
    </div>
  );
}

// ── Currency section ─────────────────────────────────────────────────────────

function CurrencySection({ cv, masked }: { cv: SmartSaveCurrencyView; masked: boolean }) {
  const [isPending, setIsPending] = useState(false);

  async function handleToggle() {
    setIsPending(true);
    try {
      if (cv.isEnabled) await pauseSmartSave(cv.currency);
      else await resumeSmartSave(cv.currency);
    } finally {
      setIsPending(false);
    }
  }

  return (
    <div className="rounded-2xl border border-border bg-card overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-6 py-4 border-b border-border">
        <div className="flex items-center gap-3">
          <span className="text-base font-semibold text-foreground">{cv.currency}</span>
          <Badge variant={cv.isEnabled ? "default" : "secondary"} className="text-xs">
            {cv.isEnabled ? "Active" : "Paused"}
          </Badge>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs text-muted-foreground"
            onClick={handleToggle}
            disabled={isPending}
          >
            {cv.isEnabled ? (
              <><Pause className="size-3 mr-1" /> Pause</>
            ) : (
              <><Play className="size-3 mr-1" /> Resume</>
            )}
          </Button>
          <Button asChild variant="ghost" size="sm" className="h-7 px-2">
            <Link href={`/smart-save/release?currency=${cv.currency}`}>
              <ArrowUpRight className="size-3.5 mr-1" />
              <span className="text-xs">Release</span>
            </Link>
          </Button>
        </div>
      </div>

      {/* Primary metric */}
      <div className="px-6 py-5">
        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide mb-1">
          Current allocation
        </p>
        <Money
          value={DomainMoney.fromMinorUnits(BigInt(cv.confirmedMinor), cv.currency)}
          masked={masked}
          size="hero"
          tone="positive"
        />
        <p className="text-xs text-muted-foreground mt-1">Virtual reservation · bank balance unchanged</p>
      </div>

      {/* Secondary metrics grid */}
      <div className={cn(
        "grid border-t border-border divide-border",
        cv.pendingCcMinor > 0 ? "grid-cols-3 divide-x" : "grid-cols-2 divide-x",
      )}>
        <MetricCell label="Releasable" masked={masked} amountMinor={cv.releasableMinor} currency={cv.currency} />
        <MetricCell label="Lifetime released" masked={masked} amountMinor={cv.totalReleasedMinor} currency={cv.currency} tone="neutral" />
        {cv.pendingCcMinor > 0 && (
          <MetricCell label="Pending (CC)" masked={masked} amountMinor={cv.pendingCcMinor} currency={cv.currency} tone="neutral" muted />
        )}
      </div>

      {/* Lifetime captured note */}
      {cv.totalCapturedMinor > 0 && (
        <div className="px-6 py-3 border-t border-border bg-muted/30">
          <span className="text-xs text-muted-foreground">
            Total ever contributed:{" "}
            <span className="font-medium text-foreground">
              {masked ? "••••" : new Intl.NumberFormat(undefined, { style: "currency", currency: cv.currency }).format(cv.totalCapturedMinor / 100)}
            </span>
            {cv.totalReversedMinor > 0 && (
              <>
                {" "}· Reversed:{" "}
                <span className="font-medium text-foreground">
                  {masked ? "••••" : new Intl.NumberFormat(undefined, { style: "currency", currency: cv.currency }).format(cv.totalReversedMinor / 100)}
                </span>
              </>
            )}
          </span>
        </div>
      )}
    </div>
  );
}

function MetricCell({
  label,
  amountMinor,
  currency,
  masked,
  tone = "positive",
  muted = false,
}: {
  label: string;
  amountMinor: number;
  currency: string;
  masked: boolean;
  tone?: "positive" | "neutral" | "negative";
  muted?: boolean;
}) {
  return (
    <div className={cn("px-4 py-4", muted && "bg-muted/20")}>
      <p className="text-xs text-muted-foreground mb-1">{label}</p>
      <Money
        value={DomainMoney.fromMinorUnits(BigInt(amountMinor), currency)}
        masked={masked}
        size="body"
        tone={tone}
      />
    </div>
  );
}

// ── Recent activity ──────────────────────────────────────────────────────────

const SS_STATUS_LABEL: Record<string, string> = {
  confirmed: "Saving",
  pending_cc: "Pending CC",
  released: "Released",
  reversed: "Reversed",
};

function RecentActivitySection({
  activity,
  masked,
}: {
  activity: SmartSaveActivityRow[];
  masked: boolean;
}) {
  return (
    <div>
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-sm font-semibold text-foreground">Recent contributions</h2>
        <Button asChild variant="ghost" size="sm" className="h-7 text-xs">
          <Link href="/smart-save/activity">See all</Link>
        </Button>
      </div>
      <div className="rounded-2xl border border-border bg-card divide-y divide-border">
        {activity.map((a) => {
          const tx = a.transaction;
          const title = tx?.merchant ?? tx?.item_name ?? tx?.description ?? `${a.currency} contribution`;
          let dateStr = "";
          try {
            dateStr = format(parseISO(tx?.occurred_at ?? a.created_at), "d MMM yyyy");
          } catch {
            dateStr = a.created_at;
          }
          const statusLabel = SS_STATUS_LABEL[a.status] ?? a.status;
          const subtitle = tx
            ? `${dateStr} · ${statusLabel}`
            : dateStr;
          return (
            <ListRow
              key={a.id}
              icon={
                <div className="flex h-9 w-9 items-center justify-center rounded-full bg-muted">
                  <PiggyBank className="h-4 w-4 text-muted-foreground" />
                </div>
              }
              title={title}
              subtitle={subtitle}
              trailing={
                <div className="flex flex-col items-end gap-0.5">
                  <Money
                    value={DomainMoney.fromMinorUnits(BigInt(a.contribution_minor), a.currency)}
                    masked={masked}
                    tone="positive"
                    size="numeric"
                  />
                  {tx && (
                    <span className="text-xs text-muted-foreground">
                      {masked ? "••••" : new Intl.NumberFormat(undefined, { style: "currency", currency: a.currency }).format(tx.amount_minor / 100)}
                    </span>
                  )}
                </div>
              }
            />
          );
        })}
      </div>
    </div>
  );
}
