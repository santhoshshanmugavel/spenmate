"use client";

import { useEffect, useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { updateTransactionSchema, type UpdateTransactionInput } from "@spencare/validation";
import type { AccountRow, CategoryRow, TransactionRow } from "@spencare/domain-application";
import { ACCOUNT_TYPE_LABELS, filterByCapability, Money as DomainMoney, formatAccountDisplayName } from "@spencare/domain-core";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { FormField } from "@/components/spencare/form-field";
import { Money } from "@/components/spencare/money";
import { toastConfirmed, toastError } from "@/lib/toast";
import { parseMoneyInput, minorUnitsToDisplay } from "@/lib/money-input";
import { updateTransactionAction, updateItemizedTransactionAction, getTransactionItemsAction, confirmMerchantForTransactionAction, createPrivateMerchantAction } from "./actions";
import { MerchantIdentityField } from "@/components/spencare/merchant-identity-field";
import { Plus, Trash2 } from "lucide-react";
import { CreateCategorySheet } from "@/components/spencare/create-category-sheet";

/**
 * Income/expense only -- api-architecture.md §5.1 scopes updateTransaction
 * to "amount/account change"; transfers are deleted+recreated instead
 * (see the update_transaction RPC's comment for why). The caller
 * (TransactionDetailDialog) only renders an Edit action for income/expense
 * types, so this component doesn't need its own type guard.
 */
type EditTransactionSheetProps = {
  transaction: TransactionRow;
  accounts: AccountRow[];
  categories: CategoryRow[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialMerchantLogoUrl?: string | null;
  onSaved: () => void;
};

export function EditTransactionSheet(props: EditTransactionSheetProps) {
  if (props.transaction.is_itemized) {
    return <EditItemizedTransactionSheet {...props} />;
  }
  return <EditSingleTransactionSheet {...props} />;
}

function EditSingleTransactionSheet({
  transaction,
  accounts,
  categories,
  open,
  onOpenChange,
  initialMerchantLogoUrl,
  onSaved,
}: EditTransactionSheetProps) {
  // Phase 28: reassignment must respect the SAME capability rule
  // create/update_transaction enforces server-side -- an income
  // transaction can never be reassigned to a credit card (it isn't an
  // income target), while an expense can move to/from Bank/Cash/Credit
  // Card. The transaction's own current account is always kept in the
  // list even if it wouldn't otherwise qualify, so the pre-selected value
  // is never silently hidden from its own selector.
  const eligibleAccounts = filterByCapability(
    accounts,
    transaction.type === "income" ? "incomeTarget" : "expenseSource",
  );
  const accountOptions = eligibleAccounts.some((a) => a.id === transaction.account_id)
    ? eligibleAccounts
    : [...eligibleAccounts, ...accounts.filter((a) => a.id === transaction.account_id)];
  const txnCurrency = accounts.find((a) => a.id === transaction.account_id)?.currency ?? "INR";
  const [display, setDisplay] = useState(minorUnitsToDisplay(transaction.amount_minor, txnCurrency));
  const [merchantIdentity, setMerchantIdentity] = useState({
    merchantId: transaction.merchant_identity_id ?? null,
    rawText: transaction.merchant ?? "",
  });
  const toDatetimeLocal = (iso: string) => {
    const d = new Date(iso);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  };
  const {
    control,
    register,
    handleSubmit,
    watch,
    formState: { errors, isSubmitting },
  } = useForm({
    resolver: zodResolver(updateTransactionSchema),
    defaultValues: {
      accountId: transaction.account_id,
      categoryId: transaction.category_id ?? "",
      amountMinor: transaction.amount_minor,
      itemName: transaction.item_name ?? "",
      merchant: transaction.merchant ?? "",
      description: transaction.description ?? "",
      occurredAt: toDatetimeLocal(transaction.occurred_at),
    },
  });

  const selectedCategoryId = watch("categoryId");
  const categoryIcon = categories.find((c) => c.id === selectedCategoryId)?.icon ?? null;

  async function onSubmit(data: UpdateTransactionInput) {
    const result = await updateTransactionAction(transaction.id, {
      ...data,
      merchant: merchantIdentity.rawText,
      occurredAt: new Date(data.occurredAt).toISOString(),
    });
    if (!result.ok) {
      toastError(result.error.message);
      return;
    }
    // Link merchant if newly selected (don't re-link if unchanged).
    // Pass original raw bank text as alias source so future transactions auto-resolve.
    if (merchantIdentity.merchantId && merchantIdentity.merchantId !== transaction.merchant_identity_id) {
      void confirmMerchantForTransactionAction(transaction.id, merchantIdentity.merchantId, transaction.merchant ?? null);
    }
    toastConfirmed("Transaction updated.");
    onSaved();
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="h-dvh w-full overflow-hidden sm:w-full sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>Edit transaction</SheetTitle>
          <SheetDescription>Update the amount, category, account, or date.</SheetDescription>
        </SheetHeader>
        <form onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-4 px-4">
          <FormField id="edit-txn-account" label="Account">
            <Controller
              control={control}
              name="accountId"
              render={({ field }) => (
                <Select value={field.value} onValueChange={field.onChange}>
                  <SelectTrigger id="edit-txn-account"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {accountOptions.map((a) => (
                      <SelectItem key={a.id} value={a.id}>
                        {formatAccountDisplayName(a)} · {ACCOUNT_TYPE_LABELS[a.type]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            />
          </FormField>
          <FormField id="edit-txn-category" label="Category">
            <Controller
              control={control}
              name="categoryId"
              render={({ field }) => (
                <Select value={field.value} onValueChange={field.onChange}>
                  <SelectTrigger id="edit-txn-category"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {categories.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              )}
            />
          </FormField>
          <FormField id="edit-txn-amount" label="Amount (INR ₹)" error={errors.amountMinor?.message}>
            <Controller
              control={control}
              name="amountMinor"
              render={({ field }) => (
                <Input
                  id="edit-txn-amount"
                  inputMode="decimal"
                  value={display}
                  onChange={(e) => {
                    const raw = e.target.value;
                    const cleaned = raw.replace(/[^0-9.]/g, "");
                    const parts = cleaned.split(".");
                    const normalized = parts.length > 2 ? parts[0] + "." + parts.slice(1).join("") : cleaned;
                    setDisplay(normalized);
                    if (normalized === "" || normalized === ".") { field.onChange(0); return; }
                    const { minor } = parseMoneyInput(normalized, txnCurrency);
                    field.onChange(minor);
                  }}
                />
              )}
            />
          </FormField>
          <FormField id="edit-txn-item-name" label="Item name (optional)">
            <Input id="edit-txn-item-name" {...register("itemName")} />
          </FormField>
          <FormField id="edit-txn-merchant" label="Merchant / Store name (optional)">
            <MerchantIdentityField
              id="edit-txn-merchant"
              value={merchantIdentity}
              onChange={(v) => { setMerchantIdentity(v); }}
              onCreateMerchant={createPrivateMerchantAction}
              initialLogoUrl={initialMerchantLogoUrl}
              categoryIconName={categoryIcon}
            />
          </FormField>
          <FormField id="edit-txn-note" label="Note (optional)">
            <Textarea id="edit-txn-note" placeholder="Any extra context about this transaction" {...register("description")} />
          </FormField>
          <FormField id="edit-txn-date" label="Date & time">
            <Input id="edit-txn-date" type="datetime-local" {...register("occurredAt")} />
          </FormField>
          <SheetFooter className="px-0">
            <Button type="submit" size="touch" className="w-full" disabled={isSubmitting}>
              {isSubmitting ? "Saving…" : "Save changes"}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}

interface EditableItem {
  id?: string;
  key: string;
  name: string;
  brand: string;
  amountText: string;
  amountMinor: number;
  categoryId: string;
  refundedMinor: number;
}

function EditItemizedTransactionSheet({
  transaction,
  accounts,
  categories,
  open,
  onOpenChange,
  initialMerchantLogoUrl,
  onSaved,
}: EditTransactionSheetProps) {
  const [categoryOptions, setCategoryOptions] = useState(categories);
  const [createCatOpen, setCreateCatOpen] = useState(false);
  const [createCategoryForItem, setCreateCategoryForItem] = useState<string | null>(null);
  const currency = accounts.find((account) => account.id === transaction.account_id)?.currency ?? transaction.currency;
  const [items, setItems] = useState<EditableItem[]>([]);
  const [itemsLoading, setItemsLoading] = useState(true);
  const [merchantIdentity, setMerchantIdentity] = useState({
    merchantId: transaction.merchant_identity_id ?? null,
    rawText: transaction.merchant ?? "",
  });
  const [accountId, setAccountId] = useState(transaction.account_id);
  const [itemName, setItemName] = useState(transaction.item_name ?? "");
  const [description, setDescription] = useState(transaction.description ?? "");
  const [occurredAt, setOccurredAt] = useState(toDatetimeLocal(transaction.occurred_at));
  const [submitting, setSubmitting] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    getTransactionItemsAction(transaction.id)
      .then((rows) => {
        if (!active) return;
        setLoadError(null);
        setItems(rows.map((row) => ({
          id: row.id,
          key: row.id,
          name: row.item_name,
          brand: row.brand ?? "",
          amountText: minorUnitsToDisplay(row.amount_minor, currency),
          amountMinor: row.amount_minor,
          categoryId: row.category_id,
          refundedMinor: row.refunded_minor,
        })));
      })
      .catch((error: unknown) => {
        if (active) setLoadError(error instanceof Error ? error.message : "Couldn't load the purchase items.");
      })
      .finally(() => { if (active) setItemsLoading(false); });
    return () => { active = false; };
  }, [open, transaction.id, currency]);

  const totalMinor = items.reduce((sum, item) => sum + item.amountMinor, 0);
  const selectedAccount = accounts.find((account) => account.id === accountId);
  const currencyAccounts = accounts.filter((account) => account.currency === currency);

  function updateItem(key: string, patch: Partial<EditableItem>) {
    setItems((current) => current.map((item) => item.key === key ? { ...item, ...patch } : item));
  }

  async function submit() {
    if (submitting) return;
    if (!items.length) {
      toastError("Add at least one item.");
      return;
    }
    if (items.some((item) => !item.name.trim() || item.amountMinor <= 0 || !item.categoryId)) {
      toastError("Each item needs a name, positive amount, and category.");
      return;
    }
    if (!Number.isSafeInteger(totalMinor) || totalMinor <= 0) {
      toastError("Enter valid item amounts.");
      return;
    }
    if (!selectedAccount) {
      toastError("Choose an account.");
      return;
    }
    setSubmitting(true);
    try {
      const result = await updateItemizedTransactionAction(transaction.id, {
        accountId,
        amountMinor: totalMinor,
        itemName: itemName || undefined,
        merchant: merchantIdentity.rawText || undefined,
        description: description || undefined,
        occurredAt: new Date(occurredAt).toISOString(),
        items: items.map(({ id, name, brand, amountMinor, categoryId }) => ({
          ...(id ? { id } : {}),
          name,
          brand: brand || undefined,
          amountMinor,
          categoryId,
        })),
      });
      if (!result.ok) {
        toastError(result.error.message);
        return;
      }
      if (merchantIdentity.merchantId && merchantIdentity.merchantId !== transaction.merchant_identity_id) {
        void confirmMerchantForTransactionAction(transaction.id, merchantIdentity.merchantId, transaction.merchant ?? null);
      }
      toastConfirmed("Transaction updated.");
      onSaved();
    } catch (error) {
      toastError(error instanceof Error ? error.message : "Couldn't save your changes.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="h-dvh w-full overflow-hidden sm:w-full sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>Edit itemized purchase</SheetTitle>
          <SheetDescription>Change the purchase details or its products. A recorded refund stays linked to its original item.</SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 space-y-4 overflow-x-hidden overflow-y-auto px-4 pb-2">
          <FormField id="edit-itemized-account" label="Account">
            <Select value={accountId} onValueChange={setAccountId}>
              <SelectTrigger id="edit-itemized-account"><SelectValue /></SelectTrigger>
              <SelectContent>
                {currencyAccounts.map((account) => (
                  <SelectItem key={account.id} value={account.id}>
                    {formatAccountDisplayName(account)} · {ACCOUNT_TYPE_LABELS[account.type]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </FormField>
          <FormField id="edit-itemized-merchant" label="Merchant / Store">
            <MerchantIdentityField
              id="edit-itemized-merchant"
              value={merchantIdentity}
              onChange={setMerchantIdentity}
              onCreateMerchant={createPrivateMerchantAction}
              initialLogoUrl={initialMerchantLogoUrl}
              placeholder="e.g. Instamart"
            />
          </FormField>
          <FormField id="edit-itemized-date" label="Date & time">
            <Input id="edit-itemized-date" type="datetime-local" value={occurredAt} onChange={(event) => setOccurredAt(event.target.value)} />
          </FormField>
          <FormField id="edit-itemized-label" label="Purchase label (optional)">
            <Input id="edit-itemized-label" value={itemName} onChange={(event) => setItemName(event.target.value)} maxLength={200} />
          </FormField>
          <FormField id="edit-itemized-note" label="Note (optional)">
            <Textarea id="edit-itemized-note" value={description} onChange={(event) => setDescription(event.target.value)} maxLength={500} />
          </FormField>

          <section className="space-y-3" aria-label="Purchase items">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold">Items</h3>
                <p className="text-xs text-muted-foreground">Item amounts must add up to the purchase total.</p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setItems((current) => [...current, {
                  key: crypto.randomUUID(),
                  name: "",
                  brand: "",
                  amountText: "",
                  amountMinor: 0,
                  categoryId: "",
                  refundedMinor: 0,
                }])}
              >
                <Plus className="mr-1 size-4" aria-hidden="true" /> Add item
              </Button>
            </div>
            {itemsLoading ? <p className="text-sm text-muted-foreground">Loading items…</p> : null}
            {loadError ? <p className="text-sm text-destructive" role="alert">{loadError}</p> : null}
            {items.map((item, index) => {
              const hasRefund = item.refundedMinor > 0;
              return (
                <div key={item.key} className="grid min-w-0 grid-cols-1 gap-3 rounded-xl border border-border/70 p-3 sm:grid-cols-2 [&>div]:min-w-0">
                  <div className="flex items-center justify-between gap-3 sm:col-span-2">
                    <p className="text-sm font-medium">Product {index + 1}</p>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-11 shrink-0"
                      disabled={hasRefund}
                      aria-label={hasRefund ? `Item ${item.name} has a refund and cannot be removed` : `Remove item ${item.name || index + 1}`}
                      onClick={() => setItems((current) => current.filter((row) => row.key !== item.key))}
                    >
                      <Trash2 className="size-4 text-destructive" aria-hidden="true" />
                    </Button>
                  </div>
                  <FormField id={`edit-item-${item.key}-name`} label={`Item ${index + 1}`}>
                    <Input id={`edit-item-${item.key}-name`} value={item.name} maxLength={200} onChange={(event) => updateItem(item.key, { name: event.target.value })} />
                  </FormField>
                  <FormField id={`edit-item-${item.key}-brand`} label="Brand (optional)">
                    <Input id={`edit-item-${item.key}-brand`} value={item.brand} maxLength={120} onChange={(event) => updateItem(item.key, { brand: event.target.value })} />
                  </FormField>
                  <FormField id={`edit-item-${item.key}-amount`} label={`Amount (${currency})`}>
                    <Input
                      id={`edit-item-${item.key}-amount`}
                      inputMode="decimal"
                      value={item.amountText}
                      disabled={hasRefund}
                      onChange={(event) => {
                        const raw = event.target.value.replace(/[^0-9.]/g, "");
                        const parts = raw.split(".");
                        const normalized = parts.length > 2 ? parts[0] + "." + parts.slice(1).join("") : raw;
                        const amountMinor = normalized === "" || normalized === "."
                          ? 0
                          : parseMoneyInput(normalized, currency).minor;
                        updateItem(item.key, { amountText: normalized, amountMinor });
                      }}
                    />
                  </FormField>
                  <div className="min-w-0">
                    <FormField id={`edit-item-${item.key}-category`} label="Category" className="min-w-0 flex-1">
                      <Select value={item.categoryId} onValueChange={(categoryId) => updateItem(item.key, { categoryId })} disabled={hasRefund}>
                        <SelectTrigger id={`edit-item-${item.key}-category`} className="w-full min-w-0"><SelectValue placeholder="Choose a category" /></SelectTrigger>
                        <SelectContent>
                          {categoryOptions.map((category) => <SelectItem key={category.id} value={category.id}>{category.name}</SelectItem>)}
                        </SelectContent>
                      </Select>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="mt-1 h-9 px-2 text-xs"
                        onClick={() => {
                          setCreateCategoryForItem(item.key);
                          setCreateCatOpen(true);
                        }}
                      >
                        <Plus className="mr-1 size-3" aria-hidden="true" /> Create category
                      </Button>
                    </FormField>
                    {hasRefund ? <p className="col-span-full text-xs text-muted-foreground">Refunded {minorUnitsToDisplay(item.refundedMinor, currency)}; amount and category are locked.</p> : null}
                  </div>
                </div>
              );
            })}
            <div className="flex items-center justify-between rounded-lg bg-muted/50 px-3 py-2">
              <span className="text-sm font-medium">Purchase total</span>
              <Money value={DomainMoney.fromMinorUnits(BigInt(totalMinor), currency as never)} size="numeric" tone="negative" />
            </div>
          </section>
          <SheetFooter className="sticky bottom-0 z-10 border-t border-border bg-popover px-0 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            <Button type="button" size="touch" className="w-full" disabled={submitting || itemsLoading || !!loadError} onClick={() => void submit()}>
              {submitting ? "Saving…" : "Save changes"}
            </Button>
          </SheetFooter>
        </div>
        <CreateCategorySheet
          open={createCatOpen}
          onOpenChange={setCreateCatOpen}
          onCreated={(newCategory) => {
            setCategoryOptions((current) => [...current, newCategory].sort((a, b) => a.name.localeCompare(b.name)));
            if (createCategoryForItem) updateItem(createCategoryForItem, { categoryId: newCategory.id });
            setCreateCategoryForItem(null);
            setCreateCatOpen(false);
          }}
        />
      </SheetContent>
    </Sheet>
  );
}

function toDatetimeLocal(iso: string): string {
  const date = new Date(iso);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
