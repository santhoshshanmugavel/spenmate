"use client";

import { useState, useId } from "react";
import { PiggyBank, ArrowUpRight, Info, Check } from "lucide-react";
import { Money as DomainMoney } from "@spencare/domain-core";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/spencare/empty-state";
import { Money } from "@/components/spencare/money";
import { ConfirmDialog } from "@/components/spencare/confirm-dialog";
import { cn } from "@/lib/utils";
import { releaseSmartSaveAction } from "./actions";

interface CurrencyView {
  currency: string;
  confirmedMinor: number;
  releasableMinor: number;
  pendingCcMinor: number;
  totalReleasedMinor: number;
}

interface Props {
  currencyViews: CurrencyView[];
  masked: boolean;
  isActivated: boolean;
}

export function ReleaseSavings({ currencyViews, masked, isActivated }: Props) {
  const [activeCurrency, setActiveCurrency] = useState<string>(
    currencyViews[0]?.currency ?? "",
  );

  if (!isActivated) {
    return (
      <EmptyState
        icon={<PiggyBank className="size-10 text-muted-foreground" />}
        title="Smart Save not activated"
        description="Activate Smart Save from the Overview to start building your pool."
        action={{ label: "Go to Overview", href: "/smart-save" }}
      />
    );
  }

  const cv = currencyViews.find((c) => c.currency === activeCurrency);

  if (currencyViews.length === 0 || !cv) {
    return (
      <EmptyState
        icon={<PiggyBank className="size-10 text-muted-foreground" />}
        title="Nothing to release yet"
        description="Contributions will appear here once eligible expenses are recorded."
        action={{ label: "View activity", href: "/smart-save/activity" }}
      />
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-foreground">Release Savings</h1>
        <p className="text-sm text-muted-foreground">
          Release your virtual allocation when you&apos;re ready to use it.
        </p>
      </div>

      {/* Currency picker */}
      {currencyViews.length > 1 && (
        <div className="flex gap-2 flex-wrap">
          {currencyViews.map((c) => (
            <button
              key={c.currency}
              onClick={() => setActiveCurrency(c.currency)}
              className={cn(
                "px-4 py-1.5 text-sm font-medium rounded-full border transition-colors",
                activeCurrency === c.currency
                  ? "bg-primary text-primary-foreground border-primary"
                  : "bg-transparent text-muted-foreground border-border hover:border-foreground hover:text-foreground",
              )}
            >
              {c.currency}
            </button>
          ))}
        </div>
      )}

      <ReleasePanel cv={cv} masked={masked} />

      {/* Explainer */}
      <div className="rounded-2xl border border-border bg-card p-5 space-y-3">
        <p className="text-sm font-semibold text-foreground">What releasing means</p>
        <ul className="space-y-2 text-sm text-muted-foreground">
          {[
            "Your bank balance does not change — this is a virtual adjustment only.",
            "The released amount is removed from your Smart Save pool.",
            "No transfer, income or expense transaction is created.",
            "New expenses continue contributing to Smart Save as normal.",
            "Pending credit-card contributions cannot be released yet.",
          ].map((item) => (
            <li key={item} className="flex items-start gap-2">
              <Info className="size-4 shrink-0 mt-0.5 text-muted-foreground/60" />
              {item}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

// ── Release panel for one currency ──────────────────────────────────────────

function ReleasePanel({ cv, masked }: { cv: CurrencyView; masked: boolean }) {
  const inputId = useId();
  const maxMajor = cv.releasableMinor / 100;
  const [inputStr, setInputStr] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [isReleasing, setIsReleasing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  const inputMajor = parseFloat(inputStr) || 0;
  const inputMinor = Math.round(inputMajor * 100);
  const isValid = inputMinor > 0 && inputMinor <= cv.releasableMinor;
  const remaining = cv.releasableMinor - inputMinor;

  const fmtCurrency = (minor: number) =>
    new Intl.NumberFormat(undefined, { style: "currency", currency: cv.currency }).format(minor / 100);

  async function handleRelease() {
    if (!isValid) return;
    setIsReleasing(true);
    setError(null);
    try {
      const key = `release:${cv.currency}:${inputMinor}:${Date.now()}`;
      const result = await releaseSmartSaveAction(cv.currency, inputMinor, key);
      if (!result.ok) {
        setError(result.error);
      } else {
        setSuccess(true);
        setInputStr("");
        setConfirmOpen(false);
      }
    } finally {
      setIsReleasing(false);
    }
  }

  if (success) {
    return (
      <div className="rounded-2xl border border-border bg-card p-8 flex flex-col items-center text-center gap-4">
        <div className="size-12 rounded-full bg-primary/10 flex items-center justify-center">
          <Check className="size-6 text-primary" />
        </div>
        <div>
          <p className="text-base font-semibold text-foreground">Savings released</p>
          <p className="text-sm text-muted-foreground mt-1">
            Your Smart Save allocation has been updated. The {cv.currency} pool balance reflects the release.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => setSuccess(false)}>
          Release more
        </Button>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-border bg-card overflow-hidden">
      {/* Pool snapshot */}
      <div className={cn(
        "grid border-b border-border divide-x divide-border",
        cv.pendingCcMinor > 0 ? "grid-cols-3" : "grid-cols-2",
      )}>
        <PoolStat label="Releasable" amountMinor={cv.releasableMinor} currency={cv.currency} masked={masked} tone="positive" />
        <PoolStat label="Previously released" amountMinor={cv.totalReleasedMinor} currency={cv.currency} masked={masked} tone="neutral" />
        {cv.pendingCcMinor > 0 && (
          <PoolStat
            label="Pending CC (not releasable)"
            amountMinor={cv.pendingCcMinor}
            currency={cv.currency}
            masked={masked}
            tone="neutral"
            muted
          />
        )}
      </div>

      {/* Amount input */}
      <div className="px-6 py-5 space-y-4">
        <div className="space-y-1.5">
          <label htmlFor={inputId} className="text-sm font-medium text-foreground">
            Amount to release ({cv.currency})
          </label>
          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground text-sm select-none">
              {new Intl.NumberFormat(undefined, { style: "currency", currency: cv.currency })
                .formatToParts(0)
                .find((p) => p.type === "currency")?.value ?? cv.currency}
            </span>
            <input
              id={inputId}
              type="number"
              min="0"
              step="0.01"
              max={maxMajor}
              value={inputStr}
              onChange={(e) => { setInputStr(e.target.value); setError(null); }}
              placeholder="0.00"
              className="w-full rounded-lg border border-border bg-background pl-9 pr-4 py-2.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary"
            />
          </div>
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Max: {masked ? "••••" : fmtCurrency(cv.releasableMinor)}</span>
            {inputMinor > 0 && inputMinor <= cv.releasableMinor && (
              <span>
                Remaining after release:{" "}
                <span className="font-medium text-foreground">
                  {masked ? "••••" : fmtCurrency(remaining)}
                </span>
              </span>
            )}
          </div>
        </div>

        {error && (
          <p className="text-sm text-destructive">{error}</p>
        )}

        <div className="flex gap-3">
          <Button
            variant="outline"
            size="sm"
            className="text-xs"
            onClick={() => setInputStr((maxMajor).toFixed(2))}
            disabled={cv.releasableMinor === 0}
          >
            Release all
          </Button>
          <Button
            size="sm"
            onClick={() => setConfirmOpen(true)}
            disabled={!isValid || isReleasing}
            className="ml-auto"
          >
            <ArrowUpRight className="size-4 mr-1.5" />
            {isReleasing ? "Releasing…" : "Release savings"}
          </Button>
        </div>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Release these savings?"
        description={
          `This will reduce your ${cv.currency} Smart Save allocation by ${fmtCurrency(inputMinor)}. ` +
          `Your bank balance will not change — this is a virtual adjustment only.`
        }
        consequences={[
          `${fmtCurrency(inputMinor)} removed from Smart Save pool`,
          "Bank balance unchanged",
          "No transaction created",
        ]}
        confirmLabel="Release"
        onConfirm={handleRelease}
        confirmDisabled={isReleasing}
      />
    </div>
  );
}

function PoolStat({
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
  tone?: "positive" | "neutral";
  muted?: boolean;
}) {
  return (
    <div className={cn("px-5 py-4", muted && "bg-muted/20")}>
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
