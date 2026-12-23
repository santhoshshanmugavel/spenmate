"use client";

import { useState, useTransition } from "react";
import { PiggyBank, ChevronRight, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { INR_SMART_SAVE_CONFIG } from "@spencare/domain-core";
import type { SmartSaveTierJson } from "@spencare/domain-infra";
import { activateSmartSave } from "./actions";

interface ActivateSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currency: string;
}

const DEFAULT_TIERS: SmartSaveTierJson[] = INR_SMART_SAVE_CONFIG.tiers.map((t) => ({
  minAmountMinor: Number(t.minAmountMinor),
  maxAmountMinor: t.maxAmountMinor !== null ? Number(t.maxAmountMinor) : null,
  roundUpToMinor: Number(t.roundUpToMinor),
  fixedContributionMinor: Number(t.fixedContributionMinor),
  percentageNumerator: Number(t.percentageNumerator),
  percentageDenominator: Number(t.percentageDenominator),
}));

const STEPS = ["What is Smart Save?", "How it works", "Review tiers", "Activate"];

export function ActivateSheet({ open, onOpenChange, currency }: ActivateSheetProps) {
  const [step, setStep] = useState(0);
  const [isPending, startTransition] = useTransition();

  function handleBack() {
    setStep((s) => Math.max(0, s - 1));
  }

  function handleNext() {
    if (step < STEPS.length - 1) {
      setStep((s) => s + 1);
    }
  }

  function handleActivate() {
    startTransition(async () => {
      await activateSmartSave(
        currency,
        DEFAULT_TIERS,
        INR_SMART_SAVE_CONFIG.exclusionThresholdMinor !== null
          ? Number(INR_SMART_SAVE_CONFIG.exclusionThresholdMinor)
          : 0,
      );
      onOpenChange(false);
      setStep(0);
    });
  }

  const isLast = step === STEPS.length - 1;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="sm:max-w-md flex flex-col gap-0 p-0 overflow-hidden">
        <SheetHeader className="px-6 pt-6 pb-4 border-b border-border">
          <SheetTitle className="flex items-center gap-2">
            <PiggyBank className="size-5 text-primary" />
            Set up Smart Save
          </SheetTitle>
          <SheetDescription>
            Step {step + 1} of {STEPS.length} — {STEPS[step]}
          </SheetDescription>
        </SheetHeader>

        <div className="flex-1 overflow-y-auto px-6 py-6">
          {step === 0 && <StepIntro />}
          {step === 1 && <StepHowItWorks />}
          {step === 2 && <StepTiers currency={currency} />}
          {step === 3 && <StepConfirm currency={currency} />}
        </div>

        <div className="flex gap-2 px-6 py-4 border-t border-border">
          {step > 0 && (
            <Button variant="outline" onClick={handleBack} disabled={isPending}>
              Back
            </Button>
          )}
          <div className="flex-1" />
          {isLast ? (
            <Button onClick={handleActivate} disabled={isPending}>
              {isPending ? "Activating…" : "Activate Smart Save"}
            </Button>
          ) : (
            <Button onClick={handleNext}>
              Continue <ChevronRight className="size-4 ml-1" />
            </Button>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function StepIntro() {
  return (
    <div className="space-y-4">
      <div className="rounded-xl bg-tinted p-5 flex flex-col items-center text-center gap-3">
        <PiggyBank className="size-10 text-primary" />
        <div>
          <p className="font-semibold text-foreground text-lg">Save automatically on every purchase</p>
          <p className="text-sm text-muted-foreground mt-1">
            Smart Save sets aside a small amount every time you spend — without touching your bank balance.
          </p>
        </div>
      </div>
      <ul className="space-y-3">
        {[
          "Virtual reservation — your bank balance is never changed",
          "Triggered automatically on every eligible expense",
          "You decide when to actually move the money to savings",
        ].map((item) => (
          <li key={item} className="flex items-start gap-3 text-sm">
            <Check className="size-4 text-primary mt-0.5 shrink-0" />
            <span className="text-foreground">{item}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function StepHowItWorks() {
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        each time you record an expense, Spenmate calculates a small contribution based on the
        transaction amount and adds it to your Smart Save pool.
      </p>
      <div className="space-y-3">
        {[
          { label: "Record an expense", desc: "Add any expense as usual in Spenmate." },
          { label: "Contribution calculated", desc: "Smart Save picks the right tier and sets aside an amount." },
          { label: "Pool grows silently", desc: "Your reserved total grows with each purchase." },
          { label: "Release when ready", desc: "Transfer the pool balance to your savings account any time." },
        ].map((item, i) => (
          <div key={item.label} className="flex gap-3">
            <span className="size-6 rounded-full bg-primary/10 text-primary text-xs font-semibold flex items-center justify-center shrink-0">
              {i + 1}
            </span>
            <div>
              <p className="text-sm font-medium text-foreground">{item.label}</p>
              <p className="text-xs text-muted-foreground">{item.desc}</p>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function StepTiers({ currency }: { currency: string }) {
  const symbol = (() => {
    try { return new Intl.NumberFormat("en", { style: "currency", currency, maximumFractionDigits: 0 }).formatToParts(0).find(p => p.type === "currency")?.value ?? currency; }
    catch { return currency; }
  })();
  const tiers = INR_SMART_SAVE_CONFIG.tiers;
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Default tiers — you can customise these later in settings.
      </p>
      <div className="space-y-2">
        {tiers.map((tier, i) => {
          const min = Number(tier.minAmountMinor) / 100;
          const max = tier.maxAmountMinor !== null ? Number(tier.maxAmountMinor) / 100 : null;
          const contribution = Number(tier.fixedContributionMinor) / 100;
          return (
            <div key={i} className="rounded-lg border border-border p-3 flex justify-between items-center">
              <span className="text-sm text-foreground">
                {symbol}{min.toLocaleString()} — {max !== null ? `${symbol}${max.toLocaleString()}` : "above"}
              </span>
              <span className="text-sm font-semibold text-primary">+{symbol}{contribution}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function StepConfirm({ currency }: { currency: string }) {
  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-border p-4 space-y-2">
        <p className="text-sm font-medium text-foreground">What you&apos;re activating</p>
        <ul className="space-y-1 text-sm text-muted-foreground">
          <li>Currency: <span className="font-medium text-foreground">{currency}</span></li>
          <li>Default tier table (4 tiers)</li>
          <li>Automatically applied to all future expenses</li>
        </ul>
      </div>
      <p className="text-xs text-muted-foreground">
        Smart Save never moves money out of your accounts. It is a virtual reservation only.
        You remain in full control of when and whether the reserved amount becomes a real transfer.
      </p>
    </div>
  );
}
