"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { formatAccountDisplayName, Money as DomainMoney, CARD_NETWORK_META } from "@spencare/domain-core";
import type {
  AccountRow,
  CreditCardObligation,
  CreditCardStatementDraft,
} from "@spencare/domain-application";
import type {
  CreditRelationship,
  CreditRelationshipAccounting,
} from "@spencare/domain-application";
import type { CreditCardBillingStatusView } from "@/app/settings/accounts/account-details-sheet";
import { Money } from "@/components/spencare/money";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  ArrowLeft,
  CreditCard,
  AlertCircle,
  CheckCircle2,
  Clock,
  ChevronDown,
  ChevronRight,
  Info,
} from "lucide-react";
import { CreditCardPaymentDialog } from "@/app/cash-flow/upcoming/credit-card-actions";
import { ConfirmDialog } from "@/components/spencare/confirm-dialog";
import {
  getStatementTransactionsAction,
  setMinimumAmountDueAction,
  removeCardFromRelationshipAction,
} from "../actions";

function money(minor: number, currency: string) {
  return DomainMoney.fromMinorUnits(BigInt(minor), currency);
}

function formatDate(iso: string | null | undefined) {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

function UtilizationBar({ percent }: { percent: number }) {
  const color = percent >= 90 ? "bg-destructive" : percent >= 50 ? "bg-warning" : "bg-primary";
  return (
    <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
      <div
        className={[color, "h-full rounded-full transition-all"].join(" ")}
        style={{ width: `${Math.min(100, percent)}%` }}
      />
    </div>
  );
}

type PaymentStatus = "statement_closed" | "due_soon" | "due_today" | "overdue" | "paid";
const STATUS_CONFIG: Record<
  PaymentStatus,
  { label: string; variant: "default" | "secondary" | "destructive" | "outline"; icon: React.ReactNode }
> = {
  statement_closed: { label: "Billed",    variant: "secondary",    icon: <Info className="size-3.5" /> },
  due_soon:         { label: "Due soon",  variant: "default",      icon: <Clock className="size-3.5" /> },
  due_today:        { label: "Due today", variant: "default",      icon: <AlertCircle className="size-3.5" /> },
  overdue:          { label: "Overdue",   variant: "destructive",  icon: <AlertCircle className="size-3.5" /> },
  paid:             { label: "Paid",      variant: "outline",      icon: <CheckCircle2 className="size-3.5" /> },
};

/** Expandable statement row with lazy-loaded transactions. */
function StatementRow({
  obligation,
  masked,
  currency,
}: {
  obligation: CreditCardObligation;
  masked: boolean;
  currency: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const [txns, setTxns] = useState<{ id: string; merchant: string | null; amountMinor: number; occurredAt: string }[] | null>(null);
  const [loading, setLoading] = useState(false);

  async function toggle() {
    if (!expanded && txns === null) {
      setLoading(true);
      const rows = await getStatementTransactionsAction(obligation.id);
      setTxns(rows);
      setLoading(false);
    }
    setExpanded((v) => !v);
  }

  const statusConfig = STATUS_CONFIG[obligation.status as PaymentStatus] ?? STATUS_CONFIG.statement_closed;

  return (
    <div className="border-b border-border last:border-0">
      <button
        type="button"
        onClick={toggle}
        className="w-full flex items-center gap-3 px-4 py-3.5 hover:bg-muted/40 transition-colors text-left"
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm font-medium tabular-nums">{formatDate(obligation.statementDate)}</span>
            <Badge variant={statusConfig.variant} className="flex items-center gap-1 text-xs">
              {statusConfig.icon}{statusConfig.label}
            </Badge>
            {obligation.minimumAmountDueMinor !== null && (
              <span className="text-xs text-muted-foreground">
                MAD <Money value={money(obligation.minimumAmountDueMinor, currency)} masked={masked} size="body" />
              </span>
            )}
          </div>
          <span className="text-xs text-muted-foreground">
            {formatDate(obligation.periodStart)} – {formatDate(obligation.periodEnd)}
            {obligation.dueDate ? ` · due ${formatDate(obligation.dueDate)}` : ""}
          </span>
        </div>
        <div className="shrink-0 text-right">
          <p className="text-sm font-semibold tabular-nums">
            <Money value={money(obligation.statementBalanceMinor, currency)} masked={masked} size="body" />
          </p>
          {obligation.remainingMinor < obligation.statementBalanceMinor && (
            <p className="text-xs text-muted-foreground">
              <Money value={money(obligation.remainingMinor, currency)} masked={masked} size="body" /> remaining
            </p>
          )}
        </div>
        {expanded ? (
          <ChevronDown className="size-4 text-muted-foreground shrink-0" />
        ) : (
          <ChevronRight className="size-4 text-muted-foreground shrink-0" />
        )}
      </button>
      {expanded && (
        <div className="bg-muted/20 px-4 pb-3">
          {loading ? (
            <p className="text-xs text-muted-foreground py-2">Loading…</p>
          ) : !txns || txns.length === 0 ? (
            <p className="text-xs text-muted-foreground py-2">No transactions found for this period.</p>
          ) : (
            <div className="divide-y divide-border/60">
              {txns.map((t) => (
                <div key={t.id} className="flex items-center justify-between py-2 gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-medium truncate">{t.merchant ?? "Unknown merchant"}</p>
                    <p className="text-xs text-muted-foreground">{formatDate(t.occurredAt)}</p>
                  </div>
                  <p className="text-xs tabular-nums shrink-0">
                    <Money value={money(t.amountMinor, currency)} masked={masked} size="body" />
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Dialog to record/update the issuer-reported MAD on an obligation. */
function SetMADDialog({
  open,
  onOpenChange,
  obligation,
  currency,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  obligation: CreditCardObligation;
  currency: string;
}) {
  const existing = obligation.minimumAmountDueMinor;
  const [amtStr, setAmtStr] = useState(existing !== null ? String(existing / 100) : "");
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const major = parseFloat(amtStr.replace(/,/g, ""));
    if (amtStr.trim() === "") {
      startTransition(async () => {
        try { await setMinimumAmountDueAction(obligation.id, null); onOpenChange(false); }
        catch (err) { setError(err instanceof Error ? err.message : "Failed."); }
      });
      return;
    }
    if (isNaN(major) || major < 0) { setError("Enter a valid amount or leave blank to clear."); return; }
    const minor = Math.round(major * 100);
    startTransition(async () => {
      try { await setMinimumAmountDueAction(obligation.id, minor); onOpenChange(false); }
      catch (err) { setError(err instanceof Error ? err.message : "Failed."); }
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Minimum amount due</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4 pt-1">
          <div className="space-y-1.5">
            <Label htmlFor="mad-amt">Amount ({currency})</Label>
            <Input
              id="mad-amt"
              inputMode="decimal"
              placeholder="Leave blank to clear"
              value={amtStr}
              onChange={(e) => setAmtStr(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              Enter the minimum amount due as shown on your statement. This is never auto-calculated.
            </p>
          </div>
          {error && (
            <p className="text-sm text-destructive flex items-center gap-1.5">
              <AlertCircle className="size-3.5 shrink-0" />{error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={isPending}>{isPending ? "Saving…" : "Save"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export interface CardDetailProps {
  account: AccountRow;
  allAccounts: AccountRow[];
  billingStatus: CreditCardBillingStatusView | null;
  obligation: CreditCardObligation | null;
  statements: CreditCardObligation[];
  drafts: CreditCardStatementDraft[];
  relationship: CreditRelationship | null;
  accounting: CreditRelationshipAccounting | null;
  masked: boolean;
  currency: string;
}

export function CardDetail({
  account,
  allAccounts,
  billingStatus,
  obligation,
  statements,
  drafts,
  relationship,
  accounting,
  masked,
  currency,
}: CardDetailProps) {
  const [payOpen, setPayOpen] = useState(false);
  const [madOpen, setMadOpen] = useState(false);
  const [confirmRemoveOpen, setConfirmRemoveOpen] = useState(false);
  const [removeLimit, setRemoveLimit] = useState("");
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [removeRelPending, startRemoveRel] = useTransition();

  const util = account.utilization_percent ?? null;
  const debt = account.card_debt_minor ?? 0;
  const sharedCard = Boolean(relationship);
  const limit = sharedCard ? 0 : account.credit_limit_minor ?? 0;
  const available = sharedCard ? 0 : account.available_credit_minor ?? Math.max(0, limit - debt);
  const cardUtil = sharedCard ? null : util;

  const statusConfig =
    billingStatus
      ? (STATUS_CONFIG[billingStatus.paymentStatus as PaymentStatus] ?? STATUS_CONFIG.statement_closed)
      : null;

  function handleConfirmRemove() {
    if (!relationship) return;
    const limitMajor = Number(removeLimit.replace(/,/g, ""));
    if (!Number.isFinite(limitMajor) || limitMajor <= 0) {
      setRemoveError("Enter the issuer-confirmed individual limit before removing this card.");
      return;
    }
    setRemoveError(null);
    startRemoveRel(async () => {
      await removeCardFromRelationshipAction(relationship.id, account.id, Math.round(limitMajor * 100));
      setConfirmRemoveOpen(false);
      setRemoveLimit("");
      setRemoveError(null);
    });
  }

  return (
    <div className="space-y-6">
      {/* Back link */}
      <Link
        href="/settings/accounts"
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground transition-colors"
      >
        <ArrowLeft className="size-3.5" />Back to accounts
      </Link>

      {/* Card header */}
      <div className="flex items-start gap-3">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted">
          <CreditCard className="size-5 text-muted-foreground" />
        </div>
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold tracking-tight">{formatAccountDisplayName(account)}</h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            {account.currency} credit card
            {account.card_network && account.card_network !== "other" ? (
              <span className="ml-1.5 inline-flex items-center rounded-sm bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground">
                {CARD_NETWORK_META[account.card_network as keyof typeof CARD_NETWORK_META]?.label ?? account.card_network}
              </span>
            ) : null}
          </p>
        </div>
        {billingStatus && statusConfig && (
          <Badge variant={statusConfig.variant} className="flex items-center gap-1 shrink-0 mt-1">
            {statusConfig.icon}{statusConfig.label}
          </Badge>
        )}
      </div>

      {/* Individual facility summary is only valid for a standalone card. */}
      {!sharedCard ? (
      <div className="rounded-xl border border-border p-4 space-y-3">
        <div className="grid grid-cols-3 gap-4">
          <div>
            <p className="text-xs text-muted-foreground">Owed</p>
            <p className="mt-1 text-base font-semibold tabular-nums">
              <Money value={money(debt, currency)} masked={masked} size="body" />
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Available</p>
            <p className="mt-1 text-base font-semibold tabular-nums">
              <Money value={money(available, currency)} masked={masked} size="body" />
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Limit</p>
            <p className="mt-1 text-base font-semibold tabular-nums">
              {limit > 0 ? (
                <Money value={money(limit, currency)} masked={masked} size="body" />
              ) : (
                <span className="text-muted-foreground">—</span>
              )}
            </p>
          </div>
        </div>
        {cardUtil !== null && (
          <div className="space-y-1">
            <UtilizationBar percent={cardUtil} />
            <p className="text-xs text-muted-foreground tabular-nums">{cardUtil.toFixed(1)}% utilized</p>
          </div>
        )}

        {/* Current statement summary */}
        {billingStatus && (
          <>
            <Separator />
            <div className="grid grid-cols-2 gap-3">
              <div>
                <p className="text-xs text-muted-foreground">Statement balance</p>
                <p className="mt-1 text-sm font-medium tabular-nums">
                  <Money value={money(billingStatus.statementBalanceMinor, currency)} masked={masked} size="body" />
                </p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Remaining due</p>
                <p className="mt-1 text-sm font-medium tabular-nums">
                  <Money
                    value={money(billingStatus.remainingMinor ?? billingStatus.statementBalanceMinor, currency)}
                    masked={masked}
                    size="body"
                  />
                </p>
              </div>
              {(billingStatus.openCycleBalanceMinor ?? 0) > 0 && (
                <div>
                  <p className="text-xs text-muted-foreground">Unbilled this cycle</p>
                  <p className="mt-1 text-sm font-medium tabular-nums">
                    <Money value={money(billingStatus.openCycleBalanceMinor ?? 0, currency)} masked={masked} size="body" />
                  </p>
                </div>
              )}
              {billingStatus.dueDate && (
                <div>
                  <p className="text-xs text-muted-foreground">Due date</p>
                  <p className="mt-1 text-sm font-medium">{formatDate(billingStatus.dueDate)}</p>
                </div>
              )}
              {obligation?.minimumAmountDueMinor !== null && obligation?.minimumAmountDueMinor !== undefined && (
                <div>
                  <p className="text-xs text-muted-foreground">Minimum due</p>
                  <p className="mt-1 text-sm font-medium tabular-nums">
                    <Money value={money(obligation.minimumAmountDueMinor, currency)} masked={masked} size="body" />
                  </p>
                </div>
              )}
            </div>
          </>
        )}
      </div>
      ) : (
        <div className="rounded-xl border border-border p-4">
          <p className="text-xs text-muted-foreground">Card outstanding</p>
          <p className="mt-1 text-lg font-semibold tabular-nums">
            <Money value={money(debt, currency)} masked={masked} size="body" />
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            This card uses the shared facility below. It does not have a separate credit limit.
          </p>
        </div>
      )}

      {/* Shared group */}
      {relationship && accounting && (
        <div className="rounded-xl border border-border p-4 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-xs text-muted-foreground uppercase tracking-wide font-semibold">Shared group</p>
              <p className="text-sm font-medium mt-0.5">{relationship.name}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Shared limit · {accounting.memberCount} physical {accounting.memberCount === 1 ? "card" : "cards"}
              </p>
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="text-xs text-muted-foreground"
              disabled={removeRelPending}
              onClick={() => setConfirmRemoveOpen(true)}
            >
              {removeRelPending ? "Removing…" : "Remove from group"}
            </Button>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <p className="text-xs text-muted-foreground">Group used</p>
              <p className="mt-1 text-sm font-semibold tabular-nums">
                <Money value={money(accounting.groupUsedMinor, currency)} masked={masked} size="body" />
              </p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Group available</p>
              <p className="mt-1 text-sm font-semibold tabular-nums">
                <Money value={money(accounting.groupAvailableMinor, currency)} masked={masked} size="body" />
              </p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Group limit</p>
              <p className="mt-1 text-sm font-semibold tabular-nums">
                <Money value={money(accounting.creditLimitMinor, currency)} masked={masked} size="body" />
              </p>
            </div>
          </div>
          <UtilizationBar percent={accounting.groupUtilizationPercent} />
          <p className="text-xs text-muted-foreground tabular-nums">{accounting.groupUtilizationPercent.toFixed(1)}% group utilization · {accounting.memberCount} {accounting.memberCount === 1 ? "card" : "cards"}</p>
        </div>
      )}

      {/* Actions */}
      <div className="flex flex-wrap gap-2">
        {billingStatus && (billingStatus.remainingMinor ?? billingStatus.statementBalanceMinor) > 0 && (
          <Button onClick={() => setPayOpen(true)}>Record payment</Button>
        )}
        {obligation && (
          <Button variant="outline" onClick={() => setMadOpen(true)}>
            {obligation.minimumAmountDueMinor !== null ? "Update MAD" : "Set minimum due"}
          </Button>
        )}
      </div>

      {/* Tabs: statements / billing settings */}
      <Tabs defaultValue="statements">
        <TabsList className="w-full">
          <TabsTrigger value="statements" className="flex-1">Statements</TabsTrigger>
          <TabsTrigger value="drafts" className="flex-1">Drafts{drafts.length > 0 ? ` (${drafts.length})` : ""}</TabsTrigger>
        </TabsList>

        <TabsContent value="statements" className="mt-3">
          {statements.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border p-8 text-center">
              <p className="text-sm text-muted-foreground">No closed statement cycles yet.</p>
            </div>
          ) : (
            <div className="rounded-xl border border-border overflow-hidden divide-y divide-border">
              {statements.map((s) => (
                <StatementRow
                  key={s.id}
                  obligation={s}
                  masked={masked}
                  currency={currency}
                />
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="drafts" className="mt-3">
          {drafts.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border p-8 text-center">
              <p className="text-sm text-muted-foreground">No pending statement drafts.</p>
            </div>
          ) : (
            <div className="rounded-xl border border-border overflow-hidden divide-y divide-border">
              {drafts.map((d) => (
                <div key={d.id} className="px-4 py-3 flex items-start justify-between gap-3">
                  <div>
                    <p className="text-sm font-medium tabular-nums">{formatDate(d.statementDate)}</p>
                    <p className="text-xs text-muted-foreground">
                      {formatDate(d.periodStart)} – {formatDate(d.periodEnd)}
                    </p>
                  </div>
                  <Badge variant="secondary" className="shrink-0 capitalize">{d.status}</Badge>
                </div>
              ))}
            </div>
          )}
        </TabsContent>
      </Tabs>

      {/* Payment dialog */}
      {billingStatus && obligation && (
        <CreditCardPaymentDialog
          open={payOpen}
          onOpenChange={setPayOpen}
          creditCardAccount={account}
          accounts={allAccounts}
          outstandingMinor={billingStatus.remainingMinor ?? billingStatus.statementBalanceMinor}
          masked={masked}
          onPaid={() => setPayOpen(false)}
        />
      )}

      {/* MAD dialog */}
      {obligation && (
        <SetMADDialog
          open={madOpen}
          onOpenChange={setMadOpen}
          obligation={obligation}
          currency={currency}
        />
      )}

      {/* Remove from group confirmation */}
      {relationship && (
        <ConfirmDialog
          open={confirmRemoveOpen}
          onOpenChange={setConfirmRemoveOpen}
          title="Remove from shared group?"
          consequences={[
            "The card's account, transactions, statements, and payment history are preserved.",
            "Its debt will no longer contribute to the group's shared utilization.",
            "You must enter a confirmed individual limit for the card to become independent.",
          ]}
          description={
            <span className="space-y-2">
              <span className="block">{relationship.name} remains shared by the other cards. Enter the issuer-confirmed limit to continue.</span>
              <span className="block">
                <Label htmlFor="remove-shared-limit">Individual limit ({currency})</Label>
                <Input id="remove-shared-limit" inputMode="decimal" value={removeLimit} onChange={(event) => setRemoveLimit(event.target.value)} />
                {removeError && <span className="mt-1 block text-destructive">{removeError}</span>}
              </span>
            </span>
          }
          confirmLabel={removeRelPending ? "Removing…" : "Remove from group"}
          confirmDisabled={removeRelPending}
          onConfirm={handleConfirmRemove}
        />
      )}
    </div>
  );
}
