"use client";

import { useState, useTransition } from "react";
import { AlertCircle, Plus, Trash2, CheckCircle2 } from "lucide-react";
import { isSameMonthCreditCardBillingConfigValid } from "@spencare/domain-core";
import type { AccountRow } from "@spencare/domain-application";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DayOfMonthSelect, dayOfMonthLabel } from "@/components/spencare/day-of-month-select";
import { parseMoneyInput } from "@/lib/money-input";
import { toastConfirmed } from "@/lib/toast";
import { createRelationshipWithNewCardsAction } from "./actions";

const CURRENCIES = ["INR", "USD", "EUR", "GBP"];

type Stage = "details" | "cards" | "review";

interface CardDraft {
  key: number;
  name: string;
  outstandingStr: string;
  statementCloseDay: number | null;
  paymentDueDay: number | null;
  dueDateRelationship: "same_month" | "following_month";
}

function formatMinor(minor: number, currency: string): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency,
    maximumFractionDigits: 2,
  }).format(minor / 100);
}

function toMinor(str: string, currency: string): number {
  if (!str.trim()) return 0;
  const { minor } = parseMoneyInput(str, currency);
  return minor;
}

let nextKey = 1;
function emptyCard(): CardDraft {
  return {
    key: nextKey++,
    name: "",
    outstandingStr: "",
    statementCloseDay: null,
    paymentDueDay: null,
    dueDateRelationship: "following_month",
  };
}

export function SharedFacilityWizard({
  paymentSourceAccounts,
  onDone,
}: {
  paymentSourceAccounts: AccountRow[];
  onDone: () => void;
}) {
  const [stage, setStage] = useState<Stage>("details");
  const [name, setName] = useState("");
  const [currency, setCurrency] = useState("INR");
  const [limitStr, setLimitStr] = useState("");
  const [paymentSourceId, setPaymentSourceId] = useState("__none__");
  const [cards, setCards] = useState<CardDraft[]>([emptyCard(), emptyCard()]);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const eligibleSources = paymentSourceAccounts.filter((a) => a.currency === currency);
  const limitMinor = toMinor(limitStr, currency);
  const aggregateOutstanding = cards.reduce((s, c) => s + toMinor(c.outstandingStr, currency), 0);
  const available = Math.max(0, limitMinor - aggregateOutstanding);
  const utilization = limitMinor > 0 ? Math.min(100, (aggregateOutstanding / limitMinor) * 100) : 0;

  function validateDetails(): string | null {
    if (!name.trim()) return "Facility name is required.";
    if (!CURRENCIES.includes(currency)) return "Choose a valid currency.";
    if (limitMinor <= 0) return "Enter a shared credit limit greater than zero.";
    return null;
  }

  function validateCards(): string | null {
    const valid = cards.filter((c) => c.name.trim());
    if (valid.length < 2) return "Add at least two cards.";
    for (const c of cards) {
      if (!c.name.trim()) return "Every card needs a name.";
      const parsed = parseMoneyInput(c.outstandingStr, currency);
      if (parsed.error) return `"${c.name}": ${parsed.error}`;
      if (!Number.isSafeInteger(parsed.minor) || parsed.minor < 0) {
        return `The opening outstanding for "${c.name}" must be a whole amount from 0 to 9,007,199,254,740,991.`;
      }
      if (
        c.statementCloseDay != null &&
        c.paymentDueDay != null &&
        c.dueDateRelationship === "same_month" &&
        !isSameMonthCreditCardBillingConfigValid(c.statementCloseDay, c.paymentDueDay)
      ) {
        return `The due day for "${c.name}" cannot follow its statement close in every month. Choose the following-month relationship.`;
      }
    }
    const aggregate = cards.reduce((s, c) => s + toMinor(c.outstandingStr, currency), 0);
    if (!Number.isSafeInteger(aggregate)) return "The combined opening outstanding is too large.";
    return null;
  }

  function next() {
    setError(null);
    if (stage === "details") {
      const v = validateDetails();
      if (v) { setError(v); return; }
      setStage("cards");
    } else if (stage === "cards") {
      const v = validateCards();
      if (v) { setError(v); return; }
      setStage("review");
    }
  }

  function back() {
    setError(null);
    if (stage === "cards") setStage("details");
    else if (stage === "review") setStage("cards");
  }

  function save() {
    setError(null);
    startTransition(async () => {
      const result = await createRelationshipWithNewCardsAction({
        name: name.trim(),
        creditLimitMinor: limitMinor,
        currency,
        paymentSourceAccountId: paymentSourceId === "__none__" ? null : paymentSourceId,
        cards: cards.map((c) => ({
          name: c.name.trim(),
          outstandingMinor: toMinor(c.outstandingStr, currency),
          statementCloseDay: c.statementCloseDay,
          paymentDueDay: c.paymentDueDay,
          dueDateRelationship: c.dueDateRelationship,
        })),
      });
      if (!result.ok) { setError(result.error); return; }
      toastConfirmed("Shared credit facility created.");
      onDone();
    });
  }

  return (
    <div className="space-y-4">
      <ol className="flex items-center gap-2 text-xs text-muted-foreground" aria-label="Creation steps">
        {(["details", "cards", "review"] as Stage[]).map((s, i) => (
          <li key={s} className="flex items-center gap-2">
            <span
              aria-current={stage === s ? "step" : undefined}
              className={[
                "inline-flex size-5 items-center justify-center rounded-full border",
                stage === s ? "border-primary text-primary font-medium" : "",
              ].join(" ")}
            >
              {i + 1}
            </span>
            <span className={stage === s ? "text-foreground font-medium" : ""}>
              {s === "details" ? "Facility" : s === "cards" ? "Cards" : "Review"}
            </span>
            {i < 2 && <span aria-hidden="true">›</span>}
          </li>
        ))}
      </ol>

      {stage === "details" && (
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="sf-name">Facility name</Label>
            <Input id="sf-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. IDFC FIRST Bank" maxLength={100} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="sf-currency">Currency</Label>
            <Select value={currency} onValueChange={setCurrency}>
              <SelectTrigger id="sf-currency"><SelectValue /></SelectTrigger>
              <SelectContent>
                {CURRENCIES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="sf-limit">Total shared credit limit ({currency})</Label>
            <Input id="sf-limit" inputMode="decimal" value={limitStr} onChange={(e) => setLimitStr(e.target.value.replace(/[^0-9.]/g, ""))} placeholder="75000" />
            <p className="text-xs text-muted-foreground">The issuer-set limit shared by every card in this facility.</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="sf-source">Default payment source</Label>
            <Select value={paymentSourceId} onValueChange={setPaymentSourceId}>
              <SelectTrigger id="sf-source"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__none__">None</SelectItem>
                {eligibleSources.map((a) => <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>)}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">Used for future payments from this facility.</p>
          </div>
        </div>
      )}

      {stage === "cards" && (
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Add the physical cards that share this limit. Each keeps its own billing cycle and outstanding.
          </p>
          {cards.map((card, idx) => (
            <fieldset key={card.key} className="rounded-lg border border-border p-3 space-y-3">
              <legend className="px-1 text-xs font-medium text-muted-foreground">Card {idx + 1}</legend>
              <div className="space-y-1.5">
                <Label htmlFor={`card-name-${card.key}`}>Card name</Label>
                <Input id={`card-name-${card.key}`} value={card.name} onChange={(e) => setCards((p) => p.map((c) => c.key === card.key ? { ...c, name: e.target.value } : c))} placeholder="e.g. HDFC Regalia" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`card-out-${card.key}`}>Opening outstanding ({currency})</Label>
                <Input id={`card-out-${card.key}`} inputMode="decimal" value={card.outstandingStr} onChange={(e) => setCards((p) => p.map((c) => c.key === card.key ? { ...c, outstandingStr: e.target.value.replace(/[^0-9.]/g, "") } : c))} placeholder="20000" />
                <p className="text-xs text-muted-foreground">Entered by you from your latest statement. Not verified against bank records; it is reconciled as you record transactions and import statements.</p>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor={`card-close-${card.key}`}>Statement day</Label>
                  <DayOfMonthSelect id={`card-close-${card.key}`} value={card.statementCloseDay} onChange={(v) => setCards((p) => p.map((c) => c.key === card.key ? { ...c, statementCloseDay: v } : c))} placeholder="Not set" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor={`card-due-${card.key}`}>Payment due day</Label>
                  <DayOfMonthSelect id={`card-due-${card.key}`} value={card.paymentDueDay} onChange={(v) => setCards((p) => p.map((c) => c.key === card.key ? { ...c, paymentDueDay: v } : c))} placeholder="Not set" />
                </div>
              </div>
              {card.statementCloseDay != null && (
                <div className="space-y-1.5">
                  <Label htmlFor={`card-rel-${card.key}`}>Payment due relationship</Label>
                  <Select value={card.dueDateRelationship} onValueChange={(v) => setCards((p) => p.map((c) => c.key === card.key ? { ...c, dueDateRelationship: v as "same_month" | "following_month" } : c))}>
                    <SelectTrigger id={`card-rel-${card.key}`}><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="same_month">Same calendar month</SelectItem>
                      <SelectItem value="following_month">Following calendar month</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              )}
              <Button type="button" variant="ghost" size="sm" className="text-destructive" onClick={() => setCards((p) => p.filter((c) => c.key !== card.key))} disabled={cards.length <= 2}>
                <Trash2 className="size-3.5 mr-1" />Remove card
              </Button>
            </fieldset>
          ))}
          <Button type="button" variant="outline" className="w-full" onClick={() => setCards((p) => [...p, emptyCard()])}>
            <Plus className="size-3.5 mr-1" />Add another card
          </Button>
        </div>
      )}

      {stage === "review" && (
        <div className="space-y-3">
          <div className="rounded-xl border border-border divide-y divide-border text-sm">
            <div className="flex justify-between px-4 py-2.5"><span className="text-muted-foreground">Facility</span><span className="font-medium">{name}</span></div>
            <div className="flex justify-between px-4 py-2.5"><span className="text-muted-foreground">Currency</span><span className="font-medium">{currency}</span></div>
            <div className="flex justify-between px-4 py-2.5"><span className="text-muted-foreground">Shared limit</span><span className="font-medium tabular-nums">{formatMinor(limitMinor, currency)}</span></div>
            <div className="flex justify-between px-4 py-2.5"><span className="text-muted-foreground">Aggregate outstanding</span><span className="font-medium tabular-nums">{formatMinor(aggregateOutstanding, currency)}</span></div>
            <div className="flex justify-between px-4 py-2.5"><span className="text-muted-foreground">Available credit</span><span className="font-medium tabular-nums">{formatMinor(available, currency)}</span></div>
            <div className="flex justify-between px-4 py-2.5"><span className="text-muted-foreground">Utilization</span><span className="font-medium tabular-nums">{utilization.toFixed(2)}%</span></div>
          </div>
          {aggregateOutstanding > limitMinor && (
            <p role="status" className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning">
              Aggregate opening outstanding exceeds the shared limit. The full outstanding is kept as card debt; available credit is zero and utilization is capped at 100%.
            </p>
          )}
          <div className="space-y-1">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Physical cards</p>
            {cards.map((c) => (
              <div key={c.key} className="flex items-center justify-between text-sm">
                <span>{c.name}</span>
                <span className="tabular-nums text-muted-foreground">{formatMinor(toMinor(c.outstandingStr, currency), currency)}</span>
              </div>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            These cards share one facility limit. The limit is counted once; each card keeps its own outstanding and billing cycle.
          </p>
        </div>
      )}

      {error && (
        <p role="alert" className="text-sm text-destructive flex items-center gap-1.5">
          <AlertCircle className="size-3.5 shrink-0" />{error}
        </p>
      )}

      <div className="flex justify-between gap-2 pt-1">
        <Button type="button" variant="outline" onClick={back} disabled={stage === "details" || isPending}>Back</Button>
        {stage !== "review" ? (
          <Button type="button" onClick={next}>Next</Button>
        ) : (
          <Button type="button" onClick={save} disabled={isPending}>
            <CheckCircle2 className="size-3.5 mr-1" />{isPending ? "Creating…" : "Create facility"}
          </Button>
        )}
      </div>
    </div>
  );
}
