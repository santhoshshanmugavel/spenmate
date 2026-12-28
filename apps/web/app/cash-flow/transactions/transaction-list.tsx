"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, PiggyBank, Search } from "lucide-react";
import { Money as DomainMoney, formatAccountDisplayName, getTransactionDisplay } from "@spencare/domain-core";
import type {
  AccountRow,
  CategoryRow,
  SearchTransactionsResult,
  TransactionRow,
} from "@spencare/domain-application";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { Loader, LoaderBlock } from "@/components/spencare/loader";
import { ListRow } from "@/components/spencare/list-row";
import { Money } from "@/components/spencare/money";
import { EmptyState } from "@/components/spencare/empty-state";
import { formatMinorUnits } from "@/lib/currency-format";
import { accountTag, daySubtotalMinor, formatGroupDate, groupByDate, toLocalDate, transactionHint } from "@/lib/transaction-presentation";
import { transactionTypeIcon } from "@/lib/transaction-type-icon";
import { MerchantIdentity } from "@/components/spencare/merchant-identity";
import type { MerchantDisplay } from "@/lib/merchant-display";
import { AddTransactionSheet } from "./add-transaction-sheet";
import { TransactionDetailDialog } from "./transaction-detail-dialog";
import { DeleteTransactionDialog } from "./delete-transaction-dialog";
import { searchTransactionsAction } from "./actions";

/**
 * Row anatomy (icon → merchant/description → category → account →
 * amount) and date-group headers with a subtotal are OBSERVED from
 * SP-081. Preserved verbatim; the new work on this file is the
 * search/filter toolbar at the top and the Load more pagination at
 * the bottom.
 *
 * The toolbar never filters client-side. Every input (text search,
 * category, account) runs through `searchTransactionsAction`, which
 * calls the canonical `searchTransactions` in domain-application --
 * same server-side function the Plan picker uses. Date grouping is a
 * presentation concern applied AFTER the server returns matches, so a
 * January 2024 Netflix charge surfaces alongside an October 2026 one
 * when a text query finds both. There is no "current month" bound and
 * no in-memory slice.
 */

const ALL = "__all__";

type Cursor = SearchTransactionsResult["nextCursor"];

function rowAriaLabel(
  t: TransactionRow,
  account: AccountRow | undefined,
  category: CategoryRow | undefined,
  masked: boolean,
  itemCount?: number,
): string {
  const { displayTitle } = getTransactionDisplay(t);
  const amount = masked
    ? "amount hidden"
    : formatMinorUnitsPlain(t.amount_minor, t.currency);
  const parts = [
    displayTitle,
    itemCount ? `${itemCount} items` : category?.name,
    accountTag(account),
    amount,
  ].filter(Boolean);
  return parts.join(", ");
}

function formatMinorUnitsPlain(amountMinor: number, currency: string): string {
  const f = formatMinorUnits(BigInt(amountMinor), currency);
  return `${f.symbol}${f.integerPart}.${f.decimalPart}`;
}

function trailingFor(t: TransactionRow, masked: boolean) {
  const value = DomainMoney.fromMinorUnits(BigInt(t.amount_minor), t.currency as never);
  const tone = t.type === "income" ? "positive" : t.type === "expense" ? "negative" : "neutral";
  return <Money value={value} masked={masked} size="numeric" tone={tone} />;
}

export function TransactionList({
  initialTransactions,
  initialNextCursor,
  accounts,
  allAccounts,
  categories,
  masked,
  smartSaveAllocationMap,
  initialMerchantById,
  initialItemSummaryById,
  initialHighlightId,
  initialHighlightTransaction,
  fromReview,
}: {
  initialTransactions: TransactionRow[];
  initialNextCursor: Cursor;
  /** Accounts offered by the Add/Edit transaction forms (spend-eligible only). */
  accounts: AccountRow[];
  /** Every owned account, used by the Account filter dropdown so historical transactions on archived or investment accounts remain findable. */
  allAccounts: AccountRow[];
  categories: CategoryRow[];
  masked: boolean;
  /** Pre-fetched Smart Save allocation status per transaction id (expense rows only). */
  smartSaveAllocationMap?: ReadonlyMap<string, "confirmed" | "pending_cc">;
  /** Pre-fetched merchant display data (canonical name + signed logo URL) keyed by transaction id. */
  initialMerchantById?: Record<string, MerchantDisplay>;
  initialItemSummaryById?: Record<string, { itemCount: number; categoryIds: string[] }>;
  /** Transaction ID to highlight and auto-open detail dialog on mount (from ?highlight= param). */
  initialHighlightId?: string;
  /** Pre-fetched transaction for the highlight ID. Null means the transaction was not found (deleted/unauthorized). */
  initialHighlightTransaction?: TransactionRow | null;
  /** When true, a "Back to Gmail review" button is shown so the user can return to their review context. */
  fromReview?: boolean;
}) {
  const router = useRouter();
  const [addOpen, setAddOpen] = useState(false);
  const [detail, setDetail] = useState<TransactionRow | null>(() => {
    if (!initialHighlightId) return null;
    const inList = initialTransactions.find((t) => t.id === initialHighlightId);
    return inList ?? initialHighlightTransaction ?? null;
  });
  const [quickDeleting, setQuickDeleting] = useState<TransactionRow | null>(null);

  const [query, setQuery] = useState("");
  const [categoryId, setCategoryId] = useState<string>(ALL);
  const [accountId, setAccountId] = useState<string>(ALL);
  const [typeFilter, setTypeFilter] = useState<string>(ALL);
  const [occurredFrom, setOccurredFrom] = useState("");
  const [occurredTo, setOccurredTo] = useState("");
  const [filtersSheetOpen, setFiltersSheetOpen] = useState(false);

  const [transactions, setTransactions] = useState<TransactionRow[]>(initialTransactions);
  const [nextCursor, setNextCursor] = useState<Cursor>(initialNextCursor);
  const [searching, setSearching] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  // Local SS map state — initialized from SSR prop, kept in sync with each client-side search result.
  const [ssMap, setSsMap] = useState<ReadonlyMap<string, "confirmed" | "pending_cc">>(
    smartSaveAllocationMap ?? new Map(),
  );
  const [merchantById, setMerchantById] = useState<Record<string, MerchantDisplay>>(
    initialMerchantById ?? {},
  );
  const [itemSummaryById, setItemSummaryById] = useState(
    initialItemSummaryById ?? {},
  );

  // Request-sequencing guard: an older in-flight response from a stale
  // search string must never overwrite a newer one. Each new fetch
  // claims a monotonically increasing token and only commits its result
  // when its token is still the latest at resolution time.
  const latestRequestId = useRef(0);
  // Treat the first render as "already have initial data"; skip the
  // debounced fetch loop until the user actually interacts, so the
  // SSR'd first page renders instantly without a redundant round-trip.
  const hydratedRef = useRef(false);

  const accountById = useMemo(() => new Map(allAccounts.map((a) => [a.id, a])), [allAccounts]);
  const categoryById = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);

  const filtersActive = query.trim() !== "" || categoryId !== ALL || accountId !== ALL || typeFilter !== ALL || occurredFrom !== "" || occurredTo !== "";
  const activeFilterCount =
    (categoryId !== ALL ? 1 : 0) +
    (accountId !== ALL ? 1 : 0) +
    (typeFilter !== ALL ? 1 : 0) +
    (occurredFrom !== "" || occurredTo !== "" ? 1 : 0);

  const runSearch = useCallback(
    async (opts: { cursor?: Cursor; append?: boolean }) => {
      const requestId = ++latestRequestId.current;
      if (opts.append) setLoadingMore(true);
      else setSearching(true);
      try {
        const page = await searchTransactionsAction({
          search: query.trim() || undefined,
          categoryId: categoryId === ALL ? undefined : categoryId,
          accountId: accountId === ALL ? undefined : accountId,
          type: typeFilter === ALL ? undefined : (typeFilter as "income" | "expense" | "transfer" | "refund"),
          occurredFrom: occurredFrom || undefined,
          occurredTo: occurredTo || undefined,
          cursor: opts.cursor ?? undefined,
        });
        if (requestId !== latestRequestId.current) return;
        setTransactions((prev) => (opts.append ? [...prev, ...page.transactions] : page.transactions));
        setNextCursor(page.nextCursor);
        setSsMap((prev) => {
          if (opts.append) {
            const next = new Map(prev);
            for (const [k, v] of Object.entries(page.smartSaveBySrcTxId)) next.set(k, v);
            return next;
          }
          return new Map(Object.entries(page.smartSaveBySrcTxId));
        });
        setMerchantById((prev) =>
          opts.append ? { ...prev, ...page.merchantById } : page.merchantById,
        );
        setItemSummaryById((prev) =>
          opts.append ? { ...prev, ...page.itemSummaryById } : page.itemSummaryById,
        );
      } finally {
        if (requestId === latestRequestId.current) {
          if (opts.append) setLoadingMore(false);
          else setSearching(false);
        }
      }
    },
    [query, categoryId, accountId, typeFilter, occurredFrom, occurredTo],
  );

  // Debounced server search whenever the user changes any filter input.
  // Deliberately skipped on first render so the SSR'd initial page is
  // kept until the user interacts; after that, every filter edit resets
  // pagination (no stale cursor from a previous query) and the client
  // issues one bounded server call per settled filter combination.
  useEffect(() => {
    if (!hydratedRef.current) {
      hydratedRef.current = true;
      return;
    }
    const handle = setTimeout(() => {
      void runSearch({});
    }, 250);
    return () => clearTimeout(handle);
  }, [runSearch]);

  function clearFilters() {
    setQuery("");
    setCategoryId(ALL);
    setAccountId(ALL);
    setTypeFilter(ALL);
    setOccurredFrom("");
    setOccurredTo("");
  }

  function handleMutated() {
    router.refresh();
  }

  const grouped = groupByDate(transactions, (t) => toLocalDate(t.occurred_at));
  const hasAnyBase = initialTransactions.length > 0 || transactions.length > 0;

  const highlightNotFound =
    !!initialHighlightId && !initialHighlightTransaction &&
    !initialTransactions.some((t) => t.id === initialHighlightId);

  return (
    <div className="space-y-6">
      {fromReview ? (
        <div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="gap-1.5 text-muted-foreground hover:text-foreground -ml-2"
            onClick={() => router.back()}
          >
            <ArrowLeft className="h-4 w-4" aria-hidden />
            Back to Gmail review
          </Button>
        </div>
      ) : null}
      {highlightNotFound ? (
        <div
          role="status"
          className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
        >
          The referenced entry could not be found — it may have been deleted.
        </div>
      ) : null}
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold text-foreground">Transactions</h1>
        <div className="flex items-center gap-2">
          <Button asChild variant="outline" size="touch">
            <Link href="/cash-flow/import">Import statement</Link>
          </Button>
          <Button size="touch" onClick={() => setAddOpen(true)}>
            + Add
          </Button>
        </div>
      </div>

      <div className="space-y-2">
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            placeholder="Search transactions"
            aria-label="Search transactions"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="pl-9"
          />
        </div>
        {/*
         * Mobile: a single "Filters" button opens a bottom sheet with the
         * Category + Account controls stacked at full width. That keeps
         * the toolbar from stacking two 160px selects beside the search
         * at phone widths, where they wrapped to a second row and still
         * felt cramped. The sheet reuses the SAME state (categoryId /
         * accountId) and the SAME server-side search, so the search
         * semantics are identical across viewports.
         *
         * Desktop (sm:) keeps the original inline selects + Clear button.
         */}
        <div className="flex items-center gap-2 sm:hidden">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setFiltersSheetOpen(true)}
            aria-label={activeFilterCount > 0 ? `Filters (${activeFilterCount} active)` : "Filters"}
            className="h-9"
          >
            Filters{activeFilterCount > 0 ? ` · ${activeFilterCount}` : ""}
          </Button>
          {activeFilterCount > 0 ? (
            <Button variant="ghost" size="sm" onClick={clearFilters} className="h-9">
              Clear
            </Button>
          ) : null}
        </div>
        <div className="hidden flex-wrap gap-2 sm:flex">
          <Select value={categoryId} onValueChange={setCategoryId}>
            <SelectTrigger aria-label="Filter by category" className="h-9 min-w-[160px] flex-1 sm:flex-none">
              <SelectValue placeholder="All categories" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All categories</SelectItem>
              {categories.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={accountId} onValueChange={setAccountId}>
            <SelectTrigger aria-label="Filter by account" className="h-9 min-w-[160px] flex-1 sm:flex-none">
              <SelectValue placeholder="All accounts" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All accounts</SelectItem>
              {allAccounts.map((a) => (
                <SelectItem key={a.id} value={a.id}>
                  {formatAccountDisplayName(a)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={typeFilter} onValueChange={setTypeFilter}>
            <SelectTrigger aria-label="Filter by type" className="h-9 min-w-[140px] flex-1 sm:flex-none">
              <SelectValue placeholder="All types" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All types</SelectItem>
              <SelectItem value="income">Income</SelectItem>
                  <SelectItem value="refund">Refunds</SelectItem>
              <SelectItem value="expense">Expenses</SelectItem>
              <SelectItem value="transfer">Transfers</SelectItem>
            </SelectContent>
          </Select>
          <Input
            type="date"
            aria-label="From date"
            value={occurredFrom}
            onChange={(e) => setOccurredFrom(e.target.value)}
            className="h-9 w-[140px] flex-none"
          />
          <Input
            type="date"
            aria-label="To date"
            value={occurredTo}
            onChange={(e) => setOccurredTo(e.target.value)}
            className="h-9 w-[140px] flex-none"
          />
          {filtersActive ? (
            <Button variant="outline" size="sm" onClick={clearFilters} aria-label="Clear filters">
              Clear
            </Button>
          ) : null}
        </div>
      </div>

      {searching && transactions.length === 0 ? (
        <Card>
          <CardContent className="p-4">
            <LoaderBlock message="Searching…" />
          </CardContent>
        </Card>
      ) : transactions.length === 0 ? (
        <Card>
          <CardContent className="p-0">
            {filtersActive ? (
              <EmptyState
                title="No transactions found"
                description="No transactions match the current search and filters."
                action={{ label: "Clear filters", onClick: clearFilters }}
              />
            ) : hasAnyBase ? (
              <EmptyState title="No transactions found" description="Nothing matches." />
            ) : (
              <EmptyState
                title="No transactions yet"
                description="Add an expense, income, or transfer to get started."
                action={{ label: "+ Add transaction", onClick: () => setAddOpen(true) }}
              />
            )}
          </CardContent>
        </Card>
      ) : null}

      {grouped.map((group) => {
        const subtotal = daySubtotalMinor(group.items);
        const subtotalMoney = DomainMoney.fromMinorUnits(BigInt(subtotal), group.items[0]?.currency ?? "INR");
        return (
          <div key={group.date} className="space-y-1.5">
            <div className="flex items-center gap-3 px-1">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground shrink-0">
                {formatGroupDate(group.date)}
              </h2>
              <div className="flex-1 h-px bg-border" />
              <Money
                value={subtotalMoney}
                masked={masked}
                size="body"
                tone="auto"
                aria-label={`Net total for ${formatGroupDate(group.date)}`}
              />
            </div>

            <Card className="overflow-hidden shadow-card">
              <CardContent className="px-2 py-1.5 space-y-0.5">
                {group.items.map((t) => {
                  const account = accountById.get(t.account_id);
                  const category = t.category_id ? categoryById.get(t.category_id) : undefined;
                  const { displayTitle, effectiveItemName, displayMerchant } = getTransactionDisplay(t);
                  const merchantDisplay = merchantById[t.id];
                  const merchantName = merchantDisplay?.canonical_name ?? displayMerchant;
                  const itemSummary = itemSummaryById[t.id];
                  const itemCategoryNames = itemSummary?.categoryIds
                    .map((id) => categoryById.get(id)?.name)
                    .filter((name): name is string => Boolean(name)) ?? [];
                  const itemSubtitle = itemSummary
                    ? `${itemSummary.itemCount} items${itemCategoryNames.length ? ` · ${itemCategoryNames.slice(0, 2).join(", ")}${itemCategoryNames.length > 2 ? ` + ${itemCategoryNames.length - 2} more` : ""}` : ""}`
                    : null;
                  const subtitle = itemSubtitle ?? (effectiveItemName && merchantName
                    ? merchantName
                    : transactionHint(t, category));
                  const ssStatus = t.type === "expense" ? ssMap.get(t.id) : undefined;
                  return (
                    <ListRow
                      key={t.id}
                      icon={
                        t.type === "transfer" || t.type === "goal_contribution" || t.type === "goal_withdrawal"
                          ? transactionTypeIcon(t.type)
                          : <MerchantIdentity canonicalName={merchantDisplay?.canonical_name || displayMerchant || displayTitle} logoUrl={merchantDisplay?.logo_url} size="sm" categoryIconName={category?.icon} categoryName={category?.name} />
                      }
                      title={displayTitle}
                      subtitle={subtitle}
                      metadata={[
                        category ? (
                          <span key="cat" className="rounded-md bg-muted px-1.5 py-0.5 text-xs">
                            {category.name}
                          </span>
                        ) : null,
                        itemSummary ? (
                          <span key="items" className="rounded-md bg-muted/70 px-1.5 py-0.5 text-xs text-muted-foreground">
                            {itemSummary.itemCount} items
                          </span>
                        ) : null,
                        account ? <span key="acct">{accountTag(account)}</span> : null,
                        ssStatus ? (
                          <span key="ss" className="inline-flex items-center gap-0.5" aria-label={ssStatus === "pending_cc" ? "Smart Save pending" : "Smart Save active"}>
                            <PiggyBank className={`size-3 ${ssStatus === "pending_cc" ? "text-muted-foreground" : "text-primary"}`} aria-hidden="true" />
                          </span>
                        ) : null,
                        <span key="time" className="tabular-nums">
                          {new Date(t.occurred_at).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })}
                        </span>,
                      ].filter(Boolean)}
                      trailing={trailingFor(t, masked)}
                      onClick={() => setDetail(t)}
                      aria-label={rowAriaLabel(t, account, category, masked, itemSummary?.itemCount)}
                      hoverActions={
                        <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive hover:bg-destructive/10" onClick={() => setQuickDeleting(t)}>
                          Delete
                        </Button>
                      }
                    />
                  );
                })}
              </CardContent>
            </Card>
          </div>
        );
      })}

      {nextCursor && transactions.length > 0 ? (
        <div className="flex justify-center pt-1">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void runSearch({ cursor: nextCursor, append: true })}
            disabled={loadingMore}
          >
            {loadingMore ? (
              <span className="inline-flex items-center gap-2">
                <Loader size={16} aria-label="Loading more transactions" /> Loading…
              </span>
            ) : (
              "Load more"
            )}
          </Button>
        </div>
      ) : null}

      {/*
       * Mobile filter sheet. Opens from the "Filters" button in the
       * mobile-only toolbar branch above. Mirrors the exact Category +
       * Account state the desktop inline selects use, so filters applied
       * on mobile persist when the viewport is resized up to desktop and
       * vice versa. Bottom-sheet positioning so the controls stay close
       * to the thumb; safe-area padding so the primary action never sits
       * under the device home-indicator.
       */}
      <Sheet open={filtersSheetOpen} onOpenChange={setFiltersSheetOpen}>
        <SheetContent
          side="bottom"
          className="rounded-t-2xl px-4 pb-[calc(1.5rem+env(safe-area-inset-bottom))] pt-4 sm:px-6"
        >
          <SheetHeader className="mb-2 p-0 text-left">
            <SheetTitle>Filters</SheetTitle>
            <SheetDescription>Filter the transaction list without changing your search.</SheetDescription>
          </SheetHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="mobile-filter-category">Category</Label>
              <Select value={categoryId} onValueChange={setCategoryId}>
                <SelectTrigger id="mobile-filter-category" className="w-full">
                  <SelectValue placeholder="All categories" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All categories</SelectItem>
                  {categories.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="mobile-filter-account">Account</Label>
              <Select value={accountId} onValueChange={setAccountId}>
                <SelectTrigger id="mobile-filter-account" className="w-full">
                  <SelectValue placeholder="All accounts" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All accounts</SelectItem>
                  {allAccounts.map((a) => (
                    <SelectItem key={a.id} value={a.id}>
                      {formatAccountDisplayName(a)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="mobile-filter-type">Type</Label>
              <Select value={typeFilter} onValueChange={setTypeFilter}>
                <SelectTrigger id="mobile-filter-type" className="w-full">
                  <SelectValue placeholder="All types" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All types</SelectItem>
                  <SelectItem value="income">Income</SelectItem>
                  <SelectItem value="refund">Refunds</SelectItem>
                  <SelectItem value="expense">Expenses</SelectItem>
                  <SelectItem value="transfer">Transfers</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1.5">
                <Label htmlFor="mobile-filter-from">From</Label>
                <Input id="mobile-filter-from" type="date" aria-label="From date" value={occurredFrom} onChange={(e) => setOccurredFrom(e.target.value)} className="w-full" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="mobile-filter-to">To</Label>
                <Input id="mobile-filter-to" type="date" aria-label="To date" value={occurredTo} onChange={(e) => setOccurredTo(e.target.value)} className="w-full" />
              </div>
            </div>
            <div className="flex items-center justify-between gap-2 pt-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  clearFilters();
                  setFiltersSheetOpen(false);
                }}
                disabled={activeFilterCount === 0}
              >
                Clear filters
              </Button>
              <Button type="button" onClick={() => setFiltersSheetOpen(false)}>
                Done
              </Button>
            </div>
          </div>
        </SheetContent>
      </Sheet>

      <AddTransactionSheet
        open={addOpen}
        onOpenChange={setAddOpen}
        accounts={accounts}
        categories={categories}
        onCreated={() => {
          setAddOpen(false);
          handleMutated();
        }}
      />

      {detail ? (
        <TransactionDetailDialog
          transaction={detail}
          merchantDisplay={merchantById[detail.id]}
          account={accountById.get(detail.account_id)}
          category={detail.category_id ? categoryById.get(detail.category_id) : undefined}
          accounts={accounts}
          categories={categories}
          open={!!detail}
          onOpenChange={(o) => {
            if (!o) setDetail(null);
          }}
          onMutated={() => {
            setDetail(null);
            handleMutated();
          }}
          masked={masked}
        />
      ) : null}

      {quickDeleting ? (
        <DeleteTransactionDialog
          transaction={quickDeleting}
          account={accountById.get(quickDeleting.account_id)}
          category={quickDeleting.category_id ? categoryById.get(quickDeleting.category_id) : undefined}
          open={!!quickDeleting}
          onOpenChange={(o) => {
            if (!o) setQuickDeleting(null);
          }}
          onDeleted={() => {
            setQuickDeleting(null);
            handleMutated();
          }}
        />
      ) : null}
    </div>
  );
}
