"use client";

import { useState, useTransition, useCallback } from "react";
import { Money as DomainMoney } from "@spencare/domain-core";
import type { SmartSaveActivityRow } from "@spencare/domain-application";
import type { AccountRow, SmartSaveAllocationStatus } from "@spencare/domain-infra";
import { Money } from "@/components/spencare/money";
import { ListRow } from "@/components/spencare/list-row";
import { ConfirmDialog } from "@/components/spencare/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import {
  Banknote,
  CreditCard,
  CircleDot,
  CircleX,
  ArrowDownLeft,
  ArrowUpRight,
  Filter,
} from "lucide-react";
import { listSmartSaveActivityAction, excludeAllocationAction } from "./actions";
import { format, parseISO } from "date-fns";

// ── Status config ────────────────────────────────────────────────────────────

const STATUS_CONFIG: Record<
  SmartSaveAllocationStatus,
  { label: string; variant: "default" | "secondary" | "outline" | "destructive"; icon: React.ComponentType<{ className?: string }> }
> = {
  confirmed:   { label: "Reserved",        variant: "default",     icon: CircleDot },
  pending_cc:  { label: "Pending CC",      variant: "secondary",   icon: CreditCard },
  released:    { label: "Released",        variant: "outline",     icon: ArrowUpRight },
  reversed:    { label: "Reversed",        variant: "destructive", icon: CircleX },
};

const STATUS_FILTERS: Array<{ value: SmartSaveAllocationStatus | "all"; label: string }> = [
  { value: "all",        label: "All" },
  { value: "confirmed",  label: "Reserved" },
  { value: "pending_cc", label: "Pending CC" },
  { value: "released",   label: "Released" },
  { value: "reversed",   label: "Reversed" },
];

// ── Helpers ──────────────────────────────────────────────────────────────────

function fmtDate(iso: string) {
  try { return format(parseISO(iso), "d MMM yyyy"); } catch { return iso; }
}

function txDescription(row: SmartSaveActivityRow): string {
  const tx = row.transaction;
  if (!tx) return "Unknown transaction";
  return tx.merchant ?? tx.item_name ?? tx.description ?? "Transaction";
}

function txAmount(row: SmartSaveActivityRow): React.ReactNode {
  const tx = row.transaction;
  if (!tx) return null;
  return (
    <Money
      value={DomainMoney.fromMinorUnits(BigInt(tx.amount_minor), row.currency)}
      masked={false}
    />
  );
}

// ── Main component ────────────────────────────────────────────────────────────

interface Props {
  initialItems: SmartSaveActivityRow[];
  initialNextCursor: string | null;
  accounts: AccountRow[];
  masked: boolean;
  defaultCurrency: string;
}

export function SmartSaveActivity({
  initialItems,
  initialNextCursor,
  accounts,
  masked,
  defaultCurrency,
}: Props) {
  const accountMap = new Map(accounts.map((a) => [a.id, a]));

  const [items, setItems] = useState<SmartSaveActivityRow[]>(initialItems);
  const [nextCursor, setNextCursor] = useState<string | null>(initialNextCursor);
  const [statusFilter, setStatusFilter] = useState<SmartSaveAllocationStatus | "all">("all");
  const [currencyFilter, setCurrencyFilter] = useState<string>("all");
  const [isPending, startTransition] = useTransition();
  const [isLoadingMore, setIsLoadingMore] = useState(false);

  // Drawer state
  const [selectedRow, setSelectedRow] = useState<SmartSaveActivityRow | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  // Exclusion state
  const [excludeConfirmOpen, setExcludeConfirmOpen] = useState(false);
  const [isExcluding, setIsExcluding] = useState(false);
  const [excludeError, setExcludeError] = useState<string | null>(null);

  // Derive unique currencies from loaded items
  const currencies = Array.from(new Set(items.map((i) => i.currency)));

  const applyFilter = useCallback(
    (status: SmartSaveAllocationStatus | "all", currency: string) => {
      startTransition(async () => {
        const result = await listSmartSaveActivityAction({
          status: status === "all" ? undefined : status,
          currency: currency === "all" ? undefined : currency,
          limit: 20,
        });
        setItems(result.items);
        setNextCursor(result.nextCursor);
      });
    },
    [],
  );

  function handleStatusChange(value: SmartSaveAllocationStatus | "all") {
    setStatusFilter(value);
    applyFilter(value, currencyFilter);
  }

  function handleCurrencyChange(value: string) {
    setCurrencyFilter(value);
    applyFilter(statusFilter, value);
  }

  async function loadMore() {
    if (!nextCursor || isLoadingMore) return;
    setIsLoadingMore(true);
    try {
      const result = await listSmartSaveActivityAction({
        status: statusFilter === "all" ? undefined : statusFilter,
        currency: currencyFilter === "all" ? undefined : currencyFilter,
        capturedBefore: nextCursor,
        limit: 20,
      });
      setItems((prev) => [...prev, ...result.items]);
      setNextCursor(result.nextCursor);
    } finally {
      setIsLoadingMore(false);
    }
  }

  function openDrawer(row: SmartSaveActivityRow) {
    setSelectedRow(row);
    setExcludeError(null);
    setDrawerOpen(true);
  }

  async function handleExclude() {
    if (!selectedRow) return;
    setIsExcluding(true);
    setExcludeError(null);
    try {
      const result = await excludeAllocationAction(
        selectedRow.id,
        selectedRow.source_transaction_id,
      );
      if (!result.ok) {
        setExcludeError(result.error ?? "Failed to exclude");
      } else {
        // Update row status in list
        setItems((prev) =>
          prev.map((item) =>
            item.id === selectedRow.id ? { ...item, status: "reversed" as SmartSaveAllocationStatus } : item,
          ),
        );
        setSelectedRow((prev) => prev ? { ...prev, status: "reversed" } : prev);
        setExcludeConfirmOpen(false);
      }
    } finally {
      setIsExcluding(false);
    }
  }

  // ── Render ──────────────────────────────────────────────────────────────────

  return (
    <>
      {/* Filter bar */}
      <div className="flex flex-wrap gap-2 items-center mb-4">
        <Filter className="h-4 w-4 text-muted-foreground shrink-0" />
        {STATUS_FILTERS.map((f) => (
          <button
            key={f.value}
            onClick={() => handleStatusChange(f.value)}
            className={cn(
              "px-3 py-1 text-xs font-medium rounded-full border transition-colors",
              statusFilter === f.value
                ? "bg-primary text-primary-foreground border-primary"
                : "bg-transparent text-muted-foreground border-border hover:border-foreground hover:text-foreground",
            )}
          >
            {f.label}
          </button>
        ))}
        {currencies.length > 1 && (
          <>
            <span className="text-muted-foreground text-xs">|</span>
            {["all", ...currencies].map((c) => (
              <button
                key={c}
                onClick={() => handleCurrencyChange(c)}
                className={cn(
                  "px-3 py-1 text-xs font-medium rounded-full border transition-colors",
                  currencyFilter === c
                    ? "bg-primary text-primary-foreground border-primary"
                    : "bg-transparent text-muted-foreground border-border hover:border-foreground hover:text-foreground",
                )}
              >
                {c === "all" ? "All currencies" : c}
              </button>
            ))}
          </>
        )}
      </div>

      {/* Activity ledger */}
      <div
        className={cn(
          "rounded-2xl border border-border bg-card divide-y divide-border",
          isPending && "opacity-60 pointer-events-none",
        )}
      >
        {items.length === 0 ? (
          <div className="py-16 text-center text-muted-foreground text-sm">
            No Smart Save activity yet.
          </div>
        ) : (
          items.map((row) => {
            const cfg = STATUS_CONFIG[row.status];
            const StatusIcon = cfg?.icon ?? CircleDot;
            const account = row.transaction?.account_id
              ? accountMap.get(row.transaction.account_id)
              : undefined;

            return (
              <ListRow
                key={row.id}
                icon={
                  <div className="flex h-9 w-9 items-center justify-center rounded-full bg-muted">
                    <StatusIcon className="h-4 w-4 text-muted-foreground" />
                  </div>
                }
                title={txDescription(row)}
                subtitle={fmtDate(row.captured_at)}
                metadata={[
                  account?.name ?? undefined,
                  row.currency !== defaultCurrency ? row.currency : undefined,
                ].filter(Boolean) as string[]}
                trailing={
                  <div className="flex flex-col items-end gap-1">
                    <span className="text-sm font-medium tabular-nums">
                      {masked ? "••••" : (
                        <Money
                          value={DomainMoney.fromMinorUnits(BigInt(row.contribution_minor), row.currency)}
                          masked={false}
                        />
                      )}
                    </span>
                    <Badge variant={cfg?.variant ?? "outline"} className="text-xs">
                      {cfg?.label ?? row.status}
                    </Badge>
                  </div>
                }
                onClick={() => openDrawer(row)}
                aria-label={`${txDescription(row)} Smart Save activity`}
              />
            );
          })
        )}
      </div>

      {/* Load more */}
      {nextCursor && (
        <div className="mt-4 flex justify-center">
          <Button
            variant="outline"
            size="sm"
            onClick={loadMore}
            disabled={isLoadingMore}
          >
            {isLoadingMore ? "Loading…" : "Load more"}
          </Button>
        </div>
      )}

      {/* Detail drawer */}
      <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
        <SheetContent side="right" className="w-full sm:max-w-md overflow-y-auto">
          {selectedRow && (
            <>
              <SheetHeader className="mb-6">
                <SheetTitle>{txDescription(selectedRow)}</SheetTitle>
                <SheetDescription>
                  Smart Save allocation — {fmtDate(selectedRow.captured_at)}
                </SheetDescription>
              </SheetHeader>

              <dl className="space-y-4 text-sm">
                <DetailRow label="Status">
                  {(() => {
                    const cfg = STATUS_CONFIG[selectedRow.status];
                    return (
                      <Badge variant={cfg?.variant ?? "outline"}>
                        {cfg?.label ?? selectedRow.status}
                      </Badge>
                    );
                  })()}
                </DetailRow>

                <DetailRow label="SS Reserved">
                  {masked ? "••••" : (
                    <Money
                      value={DomainMoney.fromMinorUnits(BigInt(selectedRow.contribution_minor), selectedRow.currency)}
                      masked={false}
                    />
                  )}
                </DetailRow>

                {selectedRow.transaction && (
                  <>
                    <DetailRow label="Transaction amount">
                      {masked ? "••••" : txAmount(selectedRow)}
                    </DetailRow>
                    <DetailRow label="Transaction date">
                      {fmtDate(selectedRow.transaction.occurred_at)}
                    </DetailRow>
                  </>
                )}

                {selectedRow.transaction?.account_id && (
                  <DetailRow label="Account">
                    {accountMap.get(selectedRow.transaction.account_id)?.name ?? "Unknown account"}
                  </DetailRow>
                )}

                <DetailRow label="Currency">{selectedRow.currency}</DetailRow>

                {selectedRow.status === "pending_cc" && (
                  <div className="rounded-lg bg-muted p-3 text-xs text-muted-foreground">
                    This reservation is pending your credit card repayment. Once your card is paid,
                    this amount will be fully confirmed into your Smart Save pool.
                  </div>
                )}
              </dl>

              {/* Exclusion action — only for confirmed/pending_cc */}
              {(selectedRow.status === "confirmed" || selectedRow.status === "pending_cc") && (
                <div className="mt-8 border-t border-border pt-6">
                  <p className="text-sm text-muted-foreground mb-3">
                    Excluding this transaction will reverse the reservation and prevent Smart Save
                    from capturing it in the future.
                  </p>
                  {excludeError && (
                    <p className="text-sm text-destructive mb-2">{excludeError}</p>
                  )}
                  <Button
                    variant="outline"
                    size="sm"
                    className="text-destructive border-destructive/50 hover:bg-destructive/10"
                    onClick={() => setExcludeConfirmOpen(true)}
                    disabled={isExcluding}
                  >
                    Exclude this transaction
                  </Button>
                </div>
              )}
            </>
          )}
        </SheetContent>
      </Sheet>

      {/* Exclusion confirm dialog */}
      <ConfirmDialog
        open={excludeConfirmOpen}
        onOpenChange={setExcludeConfirmOpen}
        title="Exclude this transaction?"
        description={
          selectedRow
            ? `This will reverse the ${new Intl.NumberFormat(undefined, { style: "currency", currency: selectedRow.currency }).format(selectedRow.contribution_minor / 100)} reservation from "${txDescription(selectedRow)}" and exclude it from future Smart Save captures.`
            : undefined
        }
        consequences={[
          "The reserved amount will be released back to your pool",
          "This transaction will never trigger Smart Save again",
        ]}
        confirmLabel="Exclude"
        onConfirm={handleExclude}
        confirmDisabled={isExcluding}
      />
    </>
  );
}

function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <dt className="text-muted-foreground shrink-0">{label}</dt>
      <dd className="text-right font-medium">{children}</dd>
    </div>
  );
}
