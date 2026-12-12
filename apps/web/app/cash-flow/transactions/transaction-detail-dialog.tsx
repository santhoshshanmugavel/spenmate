"use client";

import { useEffect, useState } from "react";
import { PiggyBank } from "lucide-react";
import { Money as DomainMoney, getTransactionDisplay } from "@spencare/domain-core";
import type { AccountRow, CategoryRow, TransactionRow } from "@spencare/domain-application";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Money } from "@/components/spencare/money";
import { accountTag, transactionHint } from "@/lib/transaction-presentation";
import { EditTransactionSheet } from "./edit-transaction-sheet";
import { DeleteTransactionDialog } from "./delete-transaction-dialog";
import { getSmartSaveAllocationAction, excludeFromSmartSaveAction, removeFromSmartSaveExclusionAction, getMerchantForTransactionAction, type SmartSaveTransactionData } from "./actions";
import { MerchantIdentity } from "@/components/spencare/merchant-identity";
import type { MerchantDisplay } from "@/lib/merchant-display";

/**
 * The "Transaction Spensa Sidekick" (Phase 30B reference-fidelity
 * correction): clicking a transaction row opens a RIGHT-side panel, not a
 * centered modal or a route navigation -- `Sheet` already defaults to
 * `side="right"` (see `ui/sheet.tsx`), so this is a straight `Dialog` ->
 * `Sheet` swap, not a new primitive. Header shows Merchant/Amount/Account/
 * Date exactly as the reference structure specifies, followed by a "Spend
 * Summary" section (the same non-fabricated `transactionHint` line the
 * transaction row itself shows -- restated here with the row's own
 * category context, not a different or fancier claim) and a "Configure"
 * section (category/account, read-only here -- actual edits go through
 * `EditTransactionSheet`, opened via the Edit action below).
 *
 * SP-093 is still the only source screen for this surface and is entirely
 * Spensa-conversational (suggested-action chips) -- fabricating a chat UI
 * remains out of scope (§11 of the original approval); this keeps the
 * plain, read-only field list, just relocated into the reference's actual
 * right-side surface instead of a centered dialog.
 */

const TYPE_LABEL: Record<TransactionRow["type"], string> = {
  income: "Income",
  expense: "Expense",
  transfer: "Transfer",
  goal_contribution: "Goal contribution",
  goal_withdrawal: "Goal withdrawal",
};

const SS_STATUS_LABEL: Record<string, string> = {
  confirmed: "Saving",
  pending_cc: "Pending",
  released: "Released",
};

export function TransactionDetailDialog({
  transaction,
  account,
  category,
  accounts,
  categories,
  open,
  onOpenChange,
  onMutated,
  masked,
  merchantDisplay,
}: {
  transaction: TransactionRow;
  account?: AccountRow;
  category?: CategoryRow;
  accounts: AccountRow[];
  categories: CategoryRow[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onMutated: () => void;
  masked?: boolean;
  /** The exact display already resolved for the row, including historical unlinked merchants. */
  merchantDisplay?: MerchantDisplay;
}) {
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [ssData, setSsData] = useState<SmartSaveTransactionData | null>(null);
  const [ssExcluding, setSsExcluding] = useState(false);
  const [ssReincluding, setSsReincluding] = useState(false);
  const merchantRequestKey = JSON.stringify([transaction.id, transaction.merchant_identity_id, transaction.merchant]);
  const [fetchedMerchant, setFetchedMerchant] = useState<{ key: string; display: MerchantDisplay | null } | null>(null);

  // Reuse the row's display. Other entry points use the same user-scoped resolver,
  // not a second logo pipeline that requires a linked identity.
  useEffect(() => {
    if (!open || merchantDisplay) return;
    let active = true;
    getMerchantForTransactionAction(transaction.id)
      .then((display) => { if (active) setFetchedMerchant({ key: merchantRequestKey, display }); })
      .catch(() => { if (active) setFetchedMerchant({ key: merchantRequestKey, display: null }); });
    return () => { active = false; };
  }, [open, transaction.id, merchantRequestKey, merchantDisplay]);

  // Lazy-fetch Smart Save data when the sheet opens for an eligible expense
  useEffect(() => {
    if (!open || transaction.type !== "expense") return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Existing Smart Save loading state is reset when a different expense opens.
    setSsData(null);
    getSmartSaveAllocationAction(transaction.id).then(setSsData).catch(() => setSsData({ allocation: null, excluded: false }));
  }, [open, transaction.id, transaction.type]);

  async function handleExclude() {
    setSsExcluding(true);
    try {
      const result = await excludeFromSmartSaveAction(transaction.id);
      if (result.ok) {
        // Refresh the Smart Save data
        const updated = await getSmartSaveAllocationAction(transaction.id);
        setSsData(updated);
      }
    } finally {
      setSsExcluding(false);
    }
  }
  const value = DomainMoney.fromMinorUnits(BigInt(transaction.amount_minor), transaction.currency as never);
  const canEdit = !transaction.refund_event_id && (transaction.type === "income" || transaction.type === "expense");
  const { displayTitle, effectiveItemName, displayMerchant: rawDisplayMerchant } = getTransactionDisplay(transaction);
  // When a merchant identity is linked, prefer its canonical name + logo over raw bank text
  const merchantData = merchantDisplay ?? (fetchedMerchant?.key === merchantRequestKey ? fetchedMerchant.display : null);
  const displayMerchant = merchantData?.canonical_name ?? rawDisplayMerchant;
  const merchantLogoUrl = merchantData?.logo_url ?? null;
  const title = displayTitle;
  const hint = transactionHint(transaction, category);

  return (
    <>
      <Sheet open={open && !editing && !deleting} onOpenChange={onOpenChange}>
        {/*
         * Mobile: full-width side sheet (default is w-3/4 which leaves an
         * awkward sliver of background visible on narrow phones). Honor
         * the home-indicator safe-area at the bottom so the last button
         * is never clipped. Desktop keeps the canonical sm:max-w-sm
         * width via the primitive's own responsive class map.
         */}
        <SheetContent className="w-full pb-[calc(1.5rem+env(safe-area-inset-bottom))] sm:w-3/4 sm:pb-6">
          <SheetHeader>
            <SheetTitle className="text-base">{title}</SheetTitle>
            <SheetDescription asChild>
              <div>
                {/* Hero amount */}
                <Money
                  value={value}
                  size="hero"
                  tone={transaction.type === "income" ? "positive" : transaction.type === "expense" ? "negative" : "neutral"}
                  className="text-2xl tabular-nums"
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  {new Date(transaction.occurred_at).toLocaleString("en-IN", {
                    weekday: "short",
                    day: "numeric",
                    month: "short",
                    year: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                  {accountTag(account) ? ` · ${accountTag(account)}` : null}
                </p>
              </div>
            </SheetDescription>
          </SheetHeader>

          <div className="space-y-5 px-4">
            {hint ? (
              <div className="rounded-xl bg-muted/60 px-3 py-2.5">
                <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide mb-1">Summary</p>
                <p className="text-sm text-foreground">{hint}</p>
              </div>
            ) : null}

            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">Details</p>
              <dl className="divide-y divide-border/60">
                <div className="flex items-center justify-between gap-4 py-2 text-sm">
                  <dt className="text-muted-foreground">Type</dt>
                  <dd className="font-medium">{TYPE_LABEL[transaction.type]}</dd>
                </div>
                {effectiveItemName ? (
                  <div className="flex items-baseline justify-between gap-4 py-2 text-sm">
                    <dt className="shrink-0 text-muted-foreground">Item</dt>
                    <dd className="text-right font-medium">{effectiveItemName}</dd>
                  </div>
                ) : null}
                {displayMerchant ? (
                  <div className="flex items-center justify-between gap-4 py-2 text-sm">
                    <dt className="shrink-0 text-muted-foreground">Merchant</dt>
                    <dd className="flex items-center gap-1.5 text-right font-medium">
                      <MerchantIdentity canonicalName={displayMerchant} logoUrl={merchantLogoUrl} size="sm" categoryIconName={category?.icon} />
                      {displayMerchant}
                    </dd>
                  </div>
                ) : null}
                {category ? (
                  <div className="flex items-center justify-between gap-4 py-2 text-sm">
                    <dt className="text-muted-foreground">Category</dt>
                    <dd>
                      <span className="rounded-md bg-muted px-2 py-0.5 text-xs font-medium">{category.name}</span>
                    </dd>
                  </div>
                ) : null}
                {account ? (
                  <div className="flex items-center justify-between gap-4 py-2 text-sm">
                    <dt className="text-muted-foreground">Account</dt>
                    <dd>{accountTag(account)}</dd>
                  </div>
                ) : null}
                {transaction.description && transaction.description !== effectiveItemName ? (
                  <div className="flex items-baseline justify-between gap-4 py-2 text-sm">
                    <dt className="shrink-0 text-muted-foreground">Note</dt>
                    <dd className="text-right text-muted-foreground">{transaction.description}</dd>
                  </div>
                ) : null}
              </dl>
            </div>
          </div>

          {/* Smart Save section — expense-only, lazy-loaded */}
          {transaction.type === "expense" && ssData ? (
            <div className="px-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">
                Smart Save
              </p>
              <div className="rounded-xl border border-border bg-card px-3 py-2.5 space-y-2">
                {ssData.excluded ? (
                  <div className="flex items-center justify-between gap-4">
                    <div className="flex items-center gap-2">
                      <PiggyBank className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <p className="text-sm text-muted-foreground">Excluded from Smart Save</p>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
                      disabled={ssReincluding}
                      onClick={async () => {
                        setSsReincluding(true);
                        try {
                          const result = await removeFromSmartSaveExclusionAction(transaction.id);
                          if (result.ok) setSsData(await getSmartSaveAllocationAction(transaction.id));
                        } finally {
                          setSsReincluding(false);
                        }
                      }}
                    >
                      {ssReincluding ? "Removing…" : "Re-include"}
                    </Button>
                  </div>
                ) : ssData.allocation ? (
                  <>
                    <div className="flex items-center justify-between gap-4">
                      <div className="flex items-center gap-2">
                        <PiggyBank className="size-4 shrink-0 text-primary" aria-hidden="true" />
                        <span className="text-sm font-medium">
                          {SS_STATUS_LABEL[ssData.allocation.status] ?? ssData.allocation.status}
                        </span>
                      </div>
                      <Money
                        value={DomainMoney.fromMinorUnits(BigInt(ssData.allocation.contribution_minor), ssData.allocation.currency as never)}
                        masked={masked}
                        size="numeric"
                        tone="positive"
                      />
                    </div>
                    {ssData.allocation.status === "pending_cc" && (
                      <p className="text-xs text-muted-foreground">
                        Credit card transaction — will process when repayment is confirmed.
                      </p>
                    )}
                    {(ssData.allocation.status === "confirmed" || ssData.allocation.status === "pending_cc") && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
                        disabled={ssExcluding}
                        onClick={handleExclude}
                      >
                        {ssExcluding ? "Excluding…" : "Exclude from Smart Save"}
                      </Button>
                    )}
                  </>
                ) : (
                  <div className="flex items-center gap-2">
                    <PiggyBank className="size-4 shrink-0 text-muted-foreground/50" aria-hidden="true" />
                    <p className="text-sm text-muted-foreground">Not included in Smart Save</p>
                  </div>
                )}
              </div>
            </div>
          ) : transaction.type === "expense" && !ssData ? (
            /* Loading skeleton */
            <div className="px-4">
              <div className="h-3 w-20 animate-pulse rounded bg-muted mb-2" />
              <div className="h-14 animate-pulse rounded-xl bg-muted/60" />
            </div>
          ) : null}

          <SheetFooter className="flex-row justify-end gap-2">
            {canEdit ? (
              <Button type="button" variant="outline" onClick={() => setEditing(true)}>
                Edit
              </Button>
            ) : null}
            <Button type="button" variant="destructive" onClick={() => setDeleting(true)}>
              Delete
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      {editing ? (
        <EditTransactionSheet
          transaction={transaction}
          accounts={accounts}
          categories={categories}
          open={editing}
          onOpenChange={setEditing}
          initialMerchantLogoUrl={merchantLogoUrl}
          onSaved={() => {
            setEditing(false);
            onMutated();
          }}
        />
      ) : null}

      {deleting ? (
        <DeleteTransactionDialog
          transaction={transaction}
          account={account}
          category={category}
          open={deleting}
          onOpenChange={setDeleting}
          onDeleted={onMutated}
        />
      ) : null}
    </>
  );
}
