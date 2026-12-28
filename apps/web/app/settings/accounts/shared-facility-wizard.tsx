"use client";

import { useState, useTransition } from "react";
import { AlertCircle, Plus, Trash2, CheckCircle2 } from "lucide-react";
import { formatAccountDisplayName, isSameMonthCreditCardBillingConfigValid } from "@spencare/domain-core";
import type { AccountRow } from "@spencare/domain-application";
import { sharedFacilityCardSchema } from "@spencare/validation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DayOfMonthSelect, dayOfMonthLabel } from "@/components/spencare/day-of-month-select";
import { errorId, hintId } from "@/components/spencare/form-field";
import { InstitutionPicker } from "@/components/spencare/institution-picker";
import { CardNetworkSelect } from "@/components/spencare/card-network-select";
import { parseMoneyInput } from "@/lib/money-input";
import { toastConfirmed } from "@/lib/toast";
import { createRelationshipWithNewCardsAction } from "./actions";

const CURRENCIES = ["INR", "USD", "EUR", "GBP"];

// Single source of truth for the institution/last4 rule lives in
// @spencare/validation's sharedFacilityCardSchema; this wizard validates
// only that subset through it rather than restating the rule.
const institutionIdentitySchema = sharedFacilityCardSchema.pick({ institution: true, last4: true, cardNetwork: true });

type Stage = "details" | "cards" | "review";

type CardField = "name" | "institution" | "last4" | "cardNetwork" | "outstanding" | "dueDay";

interface CardFieldError {
  message: string;
  cardKey: number;
  field: CardField;
}

interface CardDraft {
  key: number;
  name: string;
  institution: string;
  last4: string;
  cardNetwork: string;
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
    institution: "",
    last4: "",
    cardNetwork: "",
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
  const [fieldError, setFieldError] = useState<CardFieldError | null>(null);
  const [isPending, startTransition] = useTransition();

  function fieldErrorFor(cardKey: number, field: CardField): string | undefined {
    return fieldError && fieldError.cardKey === cardKey && fieldError.field === field ? fieldError.message : undefined;
  }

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

  function validateCards(): CardFieldError | null {
    const valid = cards.filter((c) => c.name.trim());
    // These two checks are array-level, not tied to one card/field; cardKey
    // -1 never matches a real card, so the banner shows but no input is
    // highlighted (same single-error-at-a-time behavior as before).
    if (valid.length < 2) return { message: "Add at least two cards.", cardKey: -1, field: "name" };
    for (const c of cards) {
      if (!c.name.trim()) return { message: "Every card needs a name.", cardKey: c.key, field: "name" };
      // Validation rule/boundary for institution+last4 comes from the
      // shared schema (single source of truth with the Backend command
      // layer) -- only the message's card-name prefix is this wizard's own.
      const idCheck = institutionIdentitySchema.safeParse({ institution: c.institution, last4: c.last4, cardNetwork: c.cardNetwork });
      if (!idCheck.success) {
        const issue = idCheck.error.issues[0]!;
        const path0 = issue.path[0];
        const field: CardField = path0 === "last4" ? "last4" : path0 === "cardNetwork" ? "cardNetwork" : "institution";
        return { message: `"${c.name}": ${issue.message}`, cardKey: c.key, field };
      }
      const parsed = parseMoneyInput(c.outstandingStr, currency);
      if (parsed.error) return { message: `"${c.name}": ${parsed.error}`, cardKey: c.key, field: "outstanding" };
      if (!Number.isSafeInteger(parsed.minor) || parsed.minor < 0) {
        return {
          message: `The opening outstanding for "${c.name}" must be a whole amount from 0 to 9,007,199,254,740,991.`,
          cardKey: c.key,
          field: "outstanding",
        };
      }
      if (
        c.statementCloseDay != null &&
        c.paymentDueDay != null &&
        c.dueDateRelationship === "same_month" &&
        !isSameMonthCreditCardBillingConfigValid(c.statementCloseDay, c.paymentDueDay)
      ) {
        return {
          message: `The due day for "${c.name}" cannot follow its statement close in every month. Choose the following-month relationship.`,
          cardKey: c.key,
          field: "dueDay",
        };
      }
    }
    const aggregate = cards.reduce((s, c) => s + toMinor(c.outstandingStr, currency), 0);
    if (!Number.isSafeInteger(aggregate)) return { message: "The combined opening outstanding is too large.", cardKey: -1, field: "outstanding" };
    return null;
  }

  function next() {
    setError(null);
    setFieldError(null);
    if (stage === "details") {
      const v = validateDetails();
      if (v) { setError(v); return; }
      setStage("cards");
    } else if (stage === "cards") {
      const v = validateCards();
      if (v) { setError(v.message); setFieldError(v); return; }
      setStage("review");
    }
  }

  function back() {
    setError(null);
    setFieldError(null);
    if (stage === "cards") setStage("details");
    else if (stage === "review") setStage("cards");
  }

  function save() {
    setError(null);
    setFieldError(null);
    startTransition(async () => {
      const result = await createRelationshipWithNewCardsAction({
        name: name.trim(),
        creditLimitMinor: limitMinor,
        currency,
        paymentSourceAccountId: paymentSourceId === "__none__" ? null : paymentSourceId,
        cards: cards.map((c) => ({
          name: c.name.trim(),
          institution: c.institution.trim(),
          last4: c.last4,
          cardNetwork: c.cardNetwork,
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
                {eligibleSources.map((a) => <SelectItem key={a.id} value={a.id}>{formatAccountDisplayName(a)}</SelectItem>)}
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
          {cards.map((card, idx) => {
            const nameErr = fieldErrorFor(card.key, "name");
            const institutionErr = fieldErrorFor(card.key, "institution");
            const last4Err = fieldErrorFor(card.key, "last4");
            const outstandingErr = fieldErrorFor(card.key, "outstanding");
            const dueDayErr = fieldErrorFor(card.key, "dueDay");
            return (
            <fieldset key={card.key} className="rounded-lg border border-border p-3 space-y-3">
              <legend id={`card-legend-${card.key}`} className="px-1 text-xs font-medium text-muted-foreground">Card {idx + 1}</legend>
              <div className="space-y-1.5">
                <Label htmlFor={`card-name-${card.key}`}>Card name</Label>
                <Input
                  id={`card-name-${card.key}`}
                  value={card.name}
                  onChange={(e) => setCards((p) => p.map((c) => c.key === card.key ? { ...c, name: e.target.value } : c))}
                  placeholder="e.g. HDFC Regalia"
                  aria-invalid={nameErr ? true : undefined}
                  aria-describedby={nameErr ? errorId(`card-name-${card.key}`) : undefined}
                />
                {nameErr && <p id={errorId(`card-name-${card.key}`)} role="alert" className="text-xs text-destructive">{nameErr}</p>}
              </div>
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-1">
                    <Label id={`card-institution-label-${card.key}`} htmlFor={`card-institution-${card.key}`}>Institution</Label>
                    <span aria-hidden="true" className="text-destructive">*</span>
                  </span>
                  {idx > 0 && (
                    <>
                      <button
                        type="button"
                        className="inline-flex min-h-11 min-w-11 items-center justify-center px-3 text-xs font-medium text-primary hover:underline outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50"
                        disabled={!cards[0]!.institution.trim()}
                        aria-label={`Same institution as Card 1, applied to Card ${idx + 1}`}
                        aria-describedby={!cards[0]!.institution.trim() ? `card-copy-institution-hint-${card.key}` : undefined}
                        onClick={() => {
                          const firstInstitution = cards[0]!.institution;
                          setCards((p) => p.map((c) => c.key === card.key ? { ...c, institution: firstInstitution } : c));
                        }}
                      >
                        Same institution as Card 1
                      </button>
                      {!cards[0]!.institution.trim() && (
                        <span id={`card-copy-institution-hint-${card.key}`} className="sr-only">
                          Enter an institution for Card 1 first.
                        </span>
                      )}
                    </>
                  )}
                </div>
                <InstitutionPicker
                  id={`card-institution-${card.key}`}
                  required
                  aria-invalid={institutionErr ? true : undefined}
                  aria-describedby={institutionErr ? errorId(`card-institution-${card.key}`) : hintId(`card-institution-${card.key}`)}
                  aria-labelledby={`card-legend-${card.key} card-institution-label-${card.key}`}
                  value={card.institution}
                  onChange={(v) => setCards((p) => p.map((c) => c.key === card.key ? { ...c, institution: v } : c))}
                />
                {institutionErr ? (
                  <p id={errorId(`card-institution-${card.key}`)} role="alert" className="text-xs text-destructive">{institutionErr}</p>
                ) : (
                  <p id={hintId(`card-institution-${card.key}`)} className="text-xs text-muted-foreground">The bank that issues this card — used with the number ending below to match notifications automatically.</p>
                )}
              </div>
              <div className="space-y-1.5">
                <span className="flex items-center gap-1">
                  <Label id={`card-last4-label-${card.key}`} htmlFor={`card-last4-${card.key}`}>Card number ending</Label>
                  <span aria-hidden="true" className="text-destructive">*</span>
                </span>
                <Input
                  id={`card-last4-${card.key}`}
                  required
                  aria-required="true"
                  type="text"
                  inputMode="numeric"
                  maxLength={4}
                  value={card.last4}
                  onChange={(e) => setCards((p) => p.map((c) => c.key === card.key ? { ...c, last4: e.target.value.replace(/[^0-9]/g, "").slice(0, 4) } : c))}
                  placeholder="1234"
                  autoComplete="off"
                  aria-labelledby={`card-legend-${card.key} card-last4-label-${card.key}`}
                  aria-invalid={last4Err ? true : undefined}
                  aria-describedby={last4Err ? errorId(`card-last4-${card.key}`) : hintId(`card-last4-${card.key}`)}
                />
                {last4Err ? (
                  <p id={errorId(`card-last4-${card.key}`)} role="alert" className="text-xs text-destructive">{last4Err}</p>
                ) : (
                  <p id={hintId(`card-last4-${card.key}`)} className="text-xs text-muted-foreground">Enter the last 4 digits of this card so Spenmate can identify the correct card when matching card notifications.</p>
                )}
              </div>
              {/* Card network — added in Wave 1 identity update */}
              {(() => {
                const networkErr = fieldErrorFor(card.key, "cardNetwork");
                return (
                  <div className="space-y-1.5">
                    <span className="flex items-center gap-1">
                      <Label id={`card-network-label-${card.key}`} htmlFor={`card-network-${card.key}`}>Card network</Label>
                      <span aria-hidden="true" className="text-destructive">*</span>
                    </span>
                    <CardNetworkSelect
                      id={`card-network-${card.key}`}
                      required
                      aria-invalid={networkErr ? true : undefined}
                      aria-describedby={networkErr ? errorId(`card-network-${card.key}`) : hintId(`card-network-${card.key}`)}
                      value={card.cardNetwork}
                      onChange={(v) => setCards((p) => p.map((c) => c.key === card.key ? { ...c, cardNetwork: v } : c))}
                    />
                    {networkErr ? (
                      <p id={errorId(`card-network-${card.key}`)} role="alert" className="text-xs text-destructive">{networkErr}</p>
                    ) : (
                      <p id={hintId(`card-network-${card.key}`)} className="text-xs text-muted-foreground">The payment network printed on the card — Visa, Mastercard, RuPay, Amex, etc.</p>
                    )}
                  </div>
                );
              })()}
              <div className="space-y-1.5">
                <Label htmlFor={`card-out-${card.key}`}>Opening outstanding ({currency})</Label>
                <Input
                  id={`card-out-${card.key}`}
                  inputMode="decimal"
                  value={card.outstandingStr}
                  onChange={(e) => setCards((p) => p.map((c) => c.key === card.key ? { ...c, outstandingStr: e.target.value.replace(/[^0-9.]/g, "") } : c))}
                  placeholder="20000"
                  aria-invalid={outstandingErr ? true : undefined}
                  aria-describedby={outstandingErr ? errorId(`card-out-${card.key}`) : hintId(`card-out-${card.key}`)}
                />
                {outstandingErr ? (
                  <p id={errorId(`card-out-${card.key}`)} role="alert" className="text-xs text-destructive">{outstandingErr}</p>
                ) : (
                  <p id={hintId(`card-out-${card.key}`)} className="text-xs text-muted-foreground">Entered by you from your latest statement. Not verified against bank records; it is reconciled as you record transactions and import statements.</p>
                )}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor={`card-close-${card.key}`}>Statement day</Label>
                  <DayOfMonthSelect id={`card-close-${card.key}`} value={card.statementCloseDay} onChange={(v) => setCards((p) => p.map((c) => c.key === card.key ? { ...c, statementCloseDay: v } : c))} placeholder="Not set" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor={`card-due-${card.key}`}>Payment due day</Label>
                  <DayOfMonthSelect
                    id={`card-due-${card.key}`}
                    value={card.paymentDueDay}
                    onChange={(v) => setCards((p) => p.map((c) => c.key === card.key ? { ...c, paymentDueDay: v } : c))}
                    placeholder="Not set"
                    ariaInvalid={dueDayErr ? true : undefined}
                    ariaDescribedby={dueDayErr ? errorId(`card-due-${card.key}`) : undefined}
                  />
                </div>
              </div>
              {dueDayErr && <p id={errorId(`card-due-${card.key}`)} role="alert" className="text-xs text-destructive">{dueDayErr}</p>}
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
            );
          })}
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
                <span className="flex flex-col">
                  <span>{c.name}</span>
                  <span
                    className="text-xs text-muted-foreground"
                    aria-label={`${c.institution} • ending ${c.last4.split("").join(" ")}`}
                  >
                    {c.institution} • ending {c.last4}
                  </span>
                </span>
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
        // When fieldError points at a real card (cardKey !== -1), the inline
        // per-field error below already shows this exact message under the
        // offending input -- repeating it here would be a visible duplicate
        // for sighted users and a duplicate role="alert" announcement for
        // screen readers, so this banner drops both the live role and the
        // verbatim text in that case. Array-level checks (no field target,
        // cardKey -1) and the Details stage (no fieldError concept) keep the
        // banner as today, with its full message and role="alert".
        <p role={fieldError && fieldError.cardKey !== -1 ? undefined : "alert"} className="text-sm text-destructive flex items-center gap-1.5">
          <AlertCircle className="size-3.5 shrink-0" />
          {fieldError && fieldError.cardKey !== -1 ? "Fix the highlighted field below." : error}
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
