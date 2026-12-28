"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { formatAccountDisplayName, Money as DomainMoney } from "@spencare/domain-core";
import type { AccountRow } from "@spencare/domain-application";
import type {
  CreditRelationship,
  CreditRelationshipAccounting,
  CreditCardObligation,
} from "@spencare/domain-application";
import type { CreditCardBillingStatusView } from "@/app/settings/accounts/account-details-sheet";
import type { CreditCardPaymentSourceRow } from "@spencare/domain-application";
import { Money } from "@/components/spencare/money";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Separator } from "@/components/ui/separator";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ChevronRight, CreditCard, Plus, AlertCircle, CheckCircle2, Clock } from "lucide-react";
import { createRelationshipAction, addCardToRelationshipAction } from "./actions";

type PaymentStatus = "statement_closed" | "due_soon" | "due_today" | "overdue" | "paid";

const STATUS_BADGE: Record<PaymentStatus, { label: string; variant: "default" | "secondary" | "destructive" | "outline" }> = {
  statement_closed: { label: "Billed",     variant: "secondary" },
  due_soon:         { label: "Due soon",   variant: "default" },
  due_today:        { label: "Due today",  variant: "default" },
  overdue:          { label: "Overdue",    variant: "destructive" },
  paid:             { label: "Paid",       variant: "outline" },
};

function StatusBadge({ status }: { status: PaymentStatus }) {
  const { label, variant } = STATUS_BADGE[status];
  return <Badge variant={variant}>{label}</Badge>;
}

function UtilizationBar({ percent, className }: { percent: number; className?: string }) {
  const color = percent >= 90 ? "bg-destructive" : percent >= 50 ? "bg-warning" : "bg-primary";
  return (
    <div className={["h-1.5 w-full rounded-full bg-muted overflow-hidden", className].join(" ")}>
      <div className={[color, "h-full rounded-full transition-all"].join(" ")} style={{ width: `${Math.min(100, percent)}%` }} />
    </div>
  );
}

function money(minor: number, currency: string) {
  return DomainMoney.fromMinorUnits(BigInt(minor), currency);
}

/** A single physical card row inside the overview. */
function CardRow({
  account,
  billingStatus,
  masked,
  currency,
}: {
  account: AccountRow;
  billingStatus: CreditCardBillingStatusView | undefined;
  masked: boolean;
  currency: string;
}) {
  const hasStatement = !!billingStatus && billingStatus.statementBalanceMinor > 0;
  const remaining = billingStatus?.remainingMinor ?? billingStatus?.statementBalanceMinor ?? 0;
  const util = account.credit_relationship_id ? null : account.utilization_percent ?? null;

  return (
    <Link
      href={`/credit-cards/${account.id}`}
      className="flex items-center gap-4 px-4 py-3.5 hover:bg-muted/50 transition-colors group"
    >
      <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted">
        <CreditCard className="size-4 text-muted-foreground" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-sm font-medium truncate">{formatAccountDisplayName(account)}</span>
          {billingStatus && (
            <StatusBadge status={billingStatus.paymentStatus as PaymentStatus} />
          )}
        </div>
        {util !== null && (
          <div className="mt-1.5 flex items-center gap-2">
            <UtilizationBar percent={util} className="max-w-24" />
            <span className="text-xs text-muted-foreground tabular-nums">{util.toFixed(0)}% used</span>
          </div>
        )}
      </div>
      <div className="shrink-0 text-right">
        {hasStatement ? (
          <>
            <p className="text-sm font-semibold tabular-nums">
              <Money value={money(remaining, currency)} masked={masked} size="body" />
            </p>
            <p className="text-xs text-muted-foreground">remaining</p>
          </>
        ) : billingStatus?.openCycleBalanceMinor ? (
          <>
            <p className="text-sm tabular-nums text-muted-foreground">
              <Money value={money(billingStatus.openCycleBalanceMinor, currency)} masked={masked} size="body" />
            </p>
            <p className="text-xs text-muted-foreground">unbilled</p>
          </>
        ) : (
          <p className="text-xs text-muted-foreground">No statement</p>
        )}
      </div>
      <ChevronRight className="size-4 text-muted-foreground shrink-0 opacity-0 group-hover:opacity-100 transition-opacity" />
    </Link>
  );
}

/** A shared credit relationship section. */
function RelationshipSection({
  relationship,
  accounting,
  memberAccounts,
  eligibleCards,
  billingStatusByCardId,
  masked,
  currency,
}: {
  relationship: CreditRelationship;
  accounting: CreditRelationshipAccounting | undefined;
  memberAccounts: AccountRow[];
  eligibleCards: AccountRow[];
  billingStatusByCardId: Record<string, CreditCardBillingStatusView>;
  masked: boolean;
  currency: string;
}) {
  const util = accounting ? accounting.groupUtilizationPercent : null;
  const [addOpen, setAddOpen] = useState(false);

  return (
    <div className="rounded-xl border border-border overflow-hidden">
      {/* Relationship header */}
      <div className="px-4 py-3 bg-muted/30">
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="text-sm font-semibold">{relationship.name}</p>
            <p className="text-xs text-muted-foreground mt-0.5">Shared credit limit</p>
          </div>
          {accounting && (
            <div className="text-right shrink-0">
              <p className="text-sm font-semibold tabular-nums">
                <Money value={money(accounting.groupAvailableMinor, currency)} masked={masked} size="body" />
              </p>
              <p className="text-xs text-muted-foreground">available</p>
            </div>
          )}
        </div>
        {accounting && (
          <div className="mt-2 space-y-1">
            <UtilizationBar percent={accounting.groupUtilizationPercent} />
            <div className="flex justify-between text-xs text-muted-foreground tabular-nums">
              <span>
                <Money value={money(accounting.groupUsedMinor, currency)} masked={masked} size="body" />
                {" "}used
              </span>
              <span>
                <Money value={money(accounting.creditLimitMinor, currency)} masked={masked} size="body" />
                {" "}limit
              </span>
            </div>
          </div>
        )}
      </div>
      {/* Member cards */}
      <div className="divide-y divide-border">
        {memberAccounts.map((acc) => (
          <CardRow
            key={acc.id}
            account={acc}
            billingStatus={billingStatusByCardId[acc.id]}
            masked={masked}
            currency={currency}
          />
        ))}
        {memberAccounts.length === 0 && (
          <p className="px-4 py-3 text-sm text-muted-foreground">No cards in this group yet.</p>
        )}
      </div>
      {/* Add card footer */}
      <div className="px-4 py-2.5 border-t border-border bg-muted/20">
        <Button
          variant="ghost"
          size="sm"
          className="text-xs text-muted-foreground h-auto py-0.5"
          onClick={() => setAddOpen(true)}
        >
          <Plus className="size-3 mr-1" />Add card to group
        </Button>
      </div>

      <AddCardToGroupDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        relationship={relationship}
        eligibleCards={eligibleCards}
      />
    </div>
  );
}

/** Dialog to create a new shared credit relationship. */
function CreateRelationshipDialog({
  open,
  onOpenChange,
  currency,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  currency: string;
}) {
  const [name, setName] = useState("");
  const [limitStr, setLimitStr] = useState("");
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const limitMajor = parseFloat(limitStr.replace(/,/g, ""));
    if (!name.trim()) { setError("Name is required."); return; }
    if (isNaN(limitMajor) || limitMajor <= 0) { setError("Enter a valid credit limit."); return; }
    const limitMinor = Math.round(limitMajor * 100);
    startTransition(async () => {
      try {
        await createRelationshipAction({ name: name.trim(), creditLimitMinor: limitMinor, currency });
        onOpenChange(false);
        setName("");
        setLimitStr("");
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to create group.");
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>New shared credit relationship</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4 pt-1">
          <div className="space-y-1.5">
            <Label htmlFor="rel-name">Name</Label>
            <Input
              id="rel-name"
              placeholder="e.g. IDFC FIRST Bank Group"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              maxLength={100}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="rel-limit">Shared credit limit ({currency})</Label>
            <Input
              id="rel-limit"
              inputMode="decimal"
              placeholder="75000"
              value={limitStr}
              onChange={(e) => setLimitStr(e.target.value)}
              required
            />
            <p className="text-xs text-muted-foreground">The total limit shared across all cards in this group.</p>
          </div>
          {error && (
            <p className="text-sm text-destructive flex items-center gap-1.5">
              <AlertCircle className="size-3.5 shrink-0" />{error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={isPending}>{isPending ? "Creating…" : "Create"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Dialog to add an ungrouped card to an existing shared relationship. */
function AddCardToGroupDialog({
  open,
  onOpenChange,
  relationship,
  eligibleCards,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  relationship: CreditRelationship;
  eligibleCards: AccountRow[];
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function handleAdd() {
    if (!selectedId) return;
    setError(null);
    startTransition(async () => {
      try {
        await addCardToRelationshipAction(relationship.id, selectedId);
        onOpenChange(false);
        setSelectedId(null);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "";
        if (msg.includes("cc_relationship_currency_mismatch")) {
          setError(`This card uses a different currency than the "${relationship.name}" group. Only cards with the same currency can be added.`);
        } else {
          setError(msg || "Failed to add card to group.");
        }
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Add card to &ldquo;{relationship.name}&rdquo;</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 pt-1">
          {eligibleCards.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              All credit cards are already in a shared group.
            </p>
          ) : (
            <div className="divide-y divide-border rounded-lg border border-border overflow-hidden" role="group" aria-label="Select a card to add">
              {eligibleCards.map((acc) => (
                <button
                  key={acc.id}
                  type="button"
                  aria-pressed={selectedId === acc.id}
                  onClick={() => setSelectedId(acc.id)}
                  className={`w-full px-4 py-3 text-left flex items-center justify-between gap-3 transition-colors hover:bg-accent/50 ${selectedId === acc.id ? "bg-accent" : ""}`}
                >
                  <div>
                    <p className="text-sm font-medium">{formatAccountDisplayName(acc)}</p>
                    {acc.credit_limit_minor != null && (
                      <p className="text-xs text-muted-foreground">
                        Limit: {(acc.credit_limit_minor / 100).toLocaleString()}
                      </p>
                    )}
                  </div>
                  {selectedId === acc.id && <CheckCircle2 className="size-4 text-primary shrink-0" />}
                </button>
              ))}
            </div>
          )}
          {error && (
            <p className="text-sm text-destructive flex items-center gap-1.5">
              <AlertCircle className="size-3.5 shrink-0" />{error}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            disabled={!selectedId || isPending || eligibleCards.length === 0}
            onClick={handleAdd}
          >
            {isPending ? "Adding…" : "Add to group"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export interface CreditCardsOverviewProps {
  accounts: AccountRow[];
  billingStatusByCardId: Record<string, CreditCardBillingStatusView>;
  relationshipByCardId: Record<string, CreditRelationship>;
  relationships: CreditRelationship[];
  accountingByRelationshipId: Record<string, CreditRelationshipAccounting>;
  statementHistoryByCardId: Record<string, CreditCardObligation[]>;
  paymentSources: CreditCardPaymentSourceRow[];
  masked: boolean;
  currency: string;
}

export function CreditCardsOverview({
  accounts,
  billingStatusByCardId,
  relationshipByCardId,
  relationships,
  accountingByRelationshipId,
  masked,
  currency,
}: CreditCardsOverviewProps) {
  const [createRelOpen, setCreateRelOpen] = useState(false);

  // Partition cards: those in a relationship vs. independent.
  const cardsByRelationshipId: Record<string, AccountRow[]> = {};
  for (const acc of accounts) {
    const rel = relationshipByCardId[acc.id];
    if (rel) {
      (cardsByRelationshipId[rel.id] ??= []).push(acc);
    }
  }
  const independentCards = accounts.filter((a) => !relationshipByCardId[a.id]);

  // Global summary — avoid double-counting shared limits.
  // Track whether any group accounting is unavailable; if so, suppress the
  // global utilization figure rather than show a misleading number.
  const seenRelationshipIds = new Set<string>();
  let totalDebtMinor = 0;
  let totalStatementRemainingMinor = 0;
  let totalUnbilledMinor = 0;
  let totalAvailableMinor = 0;
  let totalLimitMinor = 0;
  let groupAccountingIncomplete = false;

  for (const acc of accounts) {
    const rel = relationshipByCardId[acc.id];
    const billing = billingStatusByCardId[acc.id];
    // Per-card debt (always exact)
    totalDebtMinor += acc.card_debt_minor ?? 0;
    // Statement remaining
    if (billing) {
      totalStatementRemainingMinor += billing.remainingMinor ?? billing.statementBalanceMinor ?? 0;
      totalUnbilledMinor += billing.openCycleBalanceMinor ?? 0;
    }
    // Limit and available — use group for shared, per-card for independent.
    if (rel) {
      if (!seenRelationshipIds.has(rel.id)) {
        seenRelationshipIds.add(rel.id);
        const groupAccounting = accountingByRelationshipId[rel.id];
        if (groupAccounting) {
          totalLimitMinor += groupAccounting.creditLimitMinor;
          totalAvailableMinor += groupAccounting.groupAvailableMinor;
        } else {
          // Group accounting unavailable — flag so utilization is suppressed
          groupAccountingIncomplete = true;
        }
      }
    } else {
      const limit = acc.credit_limit_minor ?? 0;
      const available = acc.available_credit_minor ?? Math.max(0, limit - (acc.card_debt_minor ?? 0));
      totalLimitMinor += limit;
      totalAvailableMinor += available;
    }
  }

  // Suppress utilization if any group accounting was missing to avoid misleading numbers.
  const globalUtilization = (!groupAccountingIncomplete && totalLimitMinor > 0)
    ? Math.min(100, (totalDebtMinor / totalLimitMinor) * 100)
    : null;

  const noCards = accounts.length === 0;

  return (
    <div className="space-y-6">
      {/* Page header */}
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Credit Cards</h1>
        <p className="text-sm text-muted-foreground mt-0.5">
          {accounts.length} {accounts.length === 1 ? "card" : "cards"} · {relationships.length} shared {relationships.length === 1 ? "group" : "groups"}
        </p>
      </div>

      {noCards ? (
        <div className="rounded-xl border border-dashed border-border p-10 text-center">
          <CreditCard className="size-8 mx-auto text-muted-foreground mb-3" />
          <p className="text-sm font-medium">No credit cards yet</p>
          <p className="text-xs text-muted-foreground mt-1">Add a credit card in Settings → Accounts to get started.</p>
        </div>
      ) : (
        <>
          {/* Global summary row */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {[
              { label: "Total owed", value: totalDebtMinor },
              { label: "Statement due", value: totalStatementRemainingMinor },
              { label: "Unbilled", value: totalUnbilledMinor },
              { label: "Available", value: totalAvailableMinor },
            ].map(({ label, value }) => (
              <div key={label} className="rounded-xl bg-muted/40 px-4 py-3">
                <p className="text-xs text-muted-foreground">{label}</p>
                <p className="mt-1 text-base font-semibold tabular-nums">
                  <Money value={money(value, currency)} masked={masked} size="body" />
                </p>
              </div>
            ))}
          </div>

          {globalUtilization !== null && (
            <div className="space-y-1">
              <UtilizationBar percent={globalUtilization} />
              <p className="text-xs text-muted-foreground tabular-nums">
                {globalUtilization.toFixed(1)}% aggregate utilization
                <span className="mx-1">·</span>
                <Money value={money(totalLimitMinor, currency)} masked={masked} size="body" /> total limit
              </p>
            </div>
          )}

          <Separator />

          {/* Shared relationship groups */}
          {relationships.length > 0 && (
            <div className="space-y-3">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Shared groups</h2>
              {relationships.map((rel) => (
                <RelationshipSection
                  key={rel.id}
                  relationship={rel}
                  accounting={accountingByRelationshipId[rel.id]}
                  memberAccounts={cardsByRelationshipId[rel.id] ?? []}
                  eligibleCards={independentCards}
                  billingStatusByCardId={billingStatusByCardId}
                  masked={masked}
                  currency={currency}
                />
              ))}
            </div>
          )}

          {/* Independent cards */}
          {independentCards.length > 0 && (
            <div className="space-y-3">
              {relationships.length > 0 && (
                <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Independent cards</h2>
              )}
              <div className="rounded-xl border border-border divide-y divide-border overflow-hidden">
                {independentCards.map((acc) => (
                  <CardRow
                    key={acc.id}
                    account={acc}
                    billingStatus={billingStatusByCardId[acc.id]}
                    masked={masked}
                    currency={currency}
                  />
                ))}
              </div>
            </div>
          )}

          <Separator />

          {/* Shared relationship management */}
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-medium">Shared credit groups</p>
              <p className="text-xs text-muted-foreground mt-0.5">
                Group physical cards that share one issuer credit limit.
              </p>
            </div>
            <Button variant="outline" size="sm" onClick={() => setCreateRelOpen(true)}>
              <Plus className="size-3.5 mr-1.5" />New group
            </Button>
          </div>
        </>
      )}

      <CreateRelationshipDialog
        open={createRelOpen}
        onOpenChange={setCreateRelOpen}
        currency={currency}
      />
    </div>
  );
}
