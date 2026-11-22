"use client";

import { useState } from "react";
import Link from "next/link";
import { PiggyBank, Pause, Play, ChevronRight, Info } from "lucide-react";
import { Money as DomainMoney } from "@spencare/domain-core";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/spencare/empty-state";
import { Money } from "@/components/spencare/money";
import { cn } from "@/lib/utils";
import type { SmartSaveConfigRow, SmartSavePoolRow } from "@spencare/domain-infra";
import { pauseSmartSave, resumeSmartSave } from "../actions";

interface Props {
  configs: SmartSaveConfigRow[];
  pools: Array<SmartSavePoolRow | null>;
  masked: boolean;
  defaultCurrency: string;
}

export function SmartSaveSettings({ configs, pools, masked, defaultCurrency }: Props) {
  if (configs.length === 0) {
    return (
      <div className="space-y-6">
        <PageHeader />
        <EmptyState
          icon={<PiggyBank className="size-10 text-muted-foreground" />}
          title="Smart Save not set up"
          description="Activate Smart Save from the Overview to start configuring it."
          action={{ label: "Go to Overview", href: "/smart-save" }}
        />
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <PageHeader />

      {configs.map((config, i) => (
        <CurrencySettings
          key={config.currency}
          config={config}
          pool={pools[i] ?? null}
          masked={masked}
        />
      ))}

      <div className="rounded-2xl border border-border bg-card p-5">
        <h3 className="text-sm font-semibold text-foreground mb-2">How Smart Save works</h3>
        <ul className="space-y-2 text-sm text-muted-foreground">
          <li className="flex gap-2">
            <Info className="size-4 shrink-0 mt-0.5 text-muted-foreground/60" />
            Contributions are virtual — your bank balance never changes automatically.
          </li>
          <li className="flex gap-2">
            <Info className="size-4 shrink-0 mt-0.5 text-muted-foreground/60" />
            Pausing stops new captures but preserves all existing allocations.
          </li>
          <li className="flex gap-2">
            <Info className="size-4 shrink-0 mt-0.5 text-muted-foreground/60" />
            Changes to tiers only affect future transactions — historical contributions retain their original config.
          </li>
          <li className="flex gap-2">
            <Info className="size-4 shrink-0 mt-0.5 text-muted-foreground/60" />
            Credit-card purchases contribute as "pending" until repayment is confirmed.
          </li>
        </ul>
      </div>
    </div>
  );
}

function PageHeader() {
  return (
    <div>
      <h1 className="text-2xl font-bold text-foreground">Settings</h1>
      <p className="text-sm text-muted-foreground">Configure how Smart Save captures contributions.</p>
    </div>
  );
}

// ── Per-currency settings block ──────────────────────────────────────────────

function CurrencySettings({
  config,
  pool,
  masked,
}: {
  config: SmartSaveConfigRow;
  pool: SmartSavePoolRow | null;
  masked: boolean;
}) {
  const [isPending, setIsPending] = useState(false);
  const [localEnabled, setLocalEnabled] = useState(config.is_enabled);

  const confirmed = pool
    ? Math.max(0, pool.total_captured_minor - pool.total_released_minor - pool.total_reversed_minor)
    : 0;

  async function handleToggle() {
    setIsPending(true);
    try {
      if (localEnabled) {
        await pauseSmartSave(config.currency);
        setLocalEnabled(false);
      } else {
        await resumeSmartSave(config.currency);
        setLocalEnabled(true);
      }
    } finally {
      setIsPending(false);
    }
  }

  // Format threshold as a currency amount for display
  const thresholdFormatted = new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: config.currency,
  }).format(config.exclusion_threshold_minor / 100);

  return (
    <div className="rounded-2xl border border-border bg-card overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-6 py-4 border-b border-border">
        <div className="flex items-center gap-3">
          <span className="text-base font-semibold text-foreground">{config.currency}</span>
          <Badge variant={localEnabled ? "default" : "secondary"} className="text-xs">
            {localEnabled ? "Active" : "Paused"}
          </Badge>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={handleToggle}
          disabled={isPending}
          className="h-8"
        >
          {localEnabled ? (
            <><Pause className="size-3.5 mr-1.5" /> Pause</>
          ) : (
            <><Play className="size-3.5 mr-1.5" /> Resume</>
          )}
        </Button>
      </div>

      {/* Pool snapshot */}
      {pool && (
        <div className="px-6 py-4 border-b border-border">
          <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide mb-3">Pool summary</p>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <MiniStat label="Allocated" amountMinor={confirmed} currency={config.currency} masked={masked} />
            <MiniStat label="Releasable" amountMinor={confirmed} currency={config.currency} masked={masked} />
            <MiniStat label="Released" amountMinor={pool.total_released_minor} currency={config.currency} masked={masked} tone="neutral" />
            {pool.total_pending_cc_minor > 0 && (
              <MiniStat label="Pending CC" amountMinor={pool.total_pending_cc_minor} currency={config.currency} masked={masked} tone="neutral" />
            )}
          </div>
        </div>
      )}

      {/* Exclusion threshold */}
      <div className="px-6 py-4 border-b border-border">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm font-medium text-foreground">Minimum transaction</p>
            <p className="text-xs text-muted-foreground mt-0.5">
              Expenses below {thresholdFormatted} are skipped.
            </p>
          </div>
          <span className="text-sm font-semibold text-foreground">{thresholdFormatted}</span>
        </div>
      </div>

      {/* Contribution tiers */}
      <div className="px-6 py-4">
        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide mb-3">Contribution tiers</p>
        <div className="space-y-2">
          {config.tiers.map((tier, i) => {
            const min = tier.minAmountMinor / 100;
            const max = tier.maxAmountMinor !== null ? tier.maxAmountMinor / 100 : null;
            const fixed = tier.fixedContributionMinor / 100;
            const roundUp = tier.roundUpToMinor / 100;
            const pct = tier.percentageNumerator > 0
              ? `${((tier.percentageNumerator / tier.percentageDenominator) * 100).toFixed(0)}%`
              : null;

            const fmt = (v: number) => new Intl.NumberFormat(undefined, { style: "currency", currency: config.currency, maximumFractionDigits: 0 }).format(v);

            const rangeLabel = max !== null
              ? `${fmt(min)} – ${fmt(max)}`
              : `${fmt(min)} and above`;

            const parts = [
              `Round up to next ${fmt(roundUp)}`,
              `+ ${fmt(fixed)} fixed`,
              pct ? `+ ${pct} of transaction` : null,
            ].filter(Boolean).join("  ·  ");

            return (
              <div
                key={i}
                className="rounded-lg border border-border p-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1"
              >
                <span className="text-sm font-medium text-foreground">{rangeLabel}</span>
                <span className="text-xs text-muted-foreground">{parts}</span>
              </div>
            );
          })}
        </div>
        <p className="text-xs text-muted-foreground mt-3">
          Tier configuration changes affect future transactions only. Historical contributions preserve their original config.
        </p>
      </div>

      {/* Eligible account types note */}
      <div className="px-6 py-3 border-t border-border bg-muted/30">
        <p className="text-xs text-muted-foreground">
          <span className="font-medium text-foreground">Eligible accounts:</span>{" "}
          Bank and cash accounts · Credit card purchases contribute as pending until repayment.
        </p>
      </div>
    </div>
  );
}

function MiniStat({
  label,
  amountMinor,
  currency,
  masked,
  tone = "positive",
}: {
  label: string;
  amountMinor: number;
  currency: string;
  masked: boolean;
  tone?: "positive" | "neutral";
}) {
  return (
    <div>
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
