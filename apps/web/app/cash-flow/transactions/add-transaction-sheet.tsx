"use client";

import { useRef, useEffect, useState } from "react";
import Link from "next/link";
import { Controller, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  createExpenseSchema,
  createIncomeSchema,
  createTransferSchema,
  type CreateTransactionInput,
} from "@spencare/validation";
import type { AccountRow, CategoryRow } from "@spencare/domain-application";
import type { ReceiptExtraction } from "@spencare/ai";
import { ACCOUNT_TYPE_LABELS, filterByCapability, formatAccountDisplayName } from "@spencare/domain-core";
import { Plus, Trash2 } from "lucide-react";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { FormField, errorId } from "@/components/spencare/form-field";
import { toastConfirmed, toastError } from "@/lib/toast";
import { CreateCategorySheet } from "@/components/spencare/create-category-sheet";
import { minorUnitsToDisplay, parseMoneyInput } from "@/lib/money-input";
import { useMoneyField } from "./use-money-field";
import { formatMinorUnits, currencySymbol, isSupportedCurrency } from "@/lib/currency-format";
import { createTransactionAction, createItemizedTransactionAction, transferAction, confirmMerchantForTransactionAction, createPrivateMerchantAction } from "./actions";
import { MerchantIdentityField } from "@/components/spencare/merchant-identity-field";
import { createItemizedExpenseSchema } from "@spencare/validation";

/**
 * No source screen exists for Add Transaction -- both SP-081 and SP-089
 * say "+Add → transaction creation (not captured)." This entire sheet is
 * RECOMMENDED, built from system-model §10's required field list (amount,
 * currency, account, date, category, merchant/description, type) and the
 * existing Sheet+Tabs pattern already established for Add Account
 * (SP-235's "one shared multi-type component" shape, reused here for
 * consistency even though no transaction screen evidences it directly).
 */

const nowLocalIso = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

function AccountSelect({
  id,
  accounts,
  value,
  onChange,
  label,
}: {
  id: string;
  accounts: AccountRow[];
  value: string;
  onChange: (v: string) => void;
  label: string;
}) {
  return (
    <FormField id={id} label={label}>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id} className="w-full min-w-0">
          <SelectValue placeholder="Choose an account" />
        </SelectTrigger>
        <SelectContent>
          {accounts.map((a) => (
            <SelectItem key={a.id} value={a.id}>
              {formatAccountDisplayName(a)} · {ACCOUNT_TYPE_LABELS[a.type]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </FormField>
  );
}

/**
 * Phase 38 §4 fix: without this, a transaction kind with zero
 * capability-eligible accounts (e.g. logging income with only a credit
 * card on file) silently rendered an empty account dropdown -- the user
 * could only discover the real problem after a validation error on
 * submit. `<GoalWizardSheet>`'s own zero-accounts branch (Phase 33)
 * already established the right pattern for this exact situation: name
 * the problem and link straight to the fix, matching NN/g #5 (error
 * prevention) and #9 (help users recognize and recover), not a form the
 * user has to submit once just to learn what's wrong.
 */
function NoEligibleAccounts({ message }: { message: string }) {
  return (
    <div className="space-y-3 py-4 text-center">
      <p className="text-sm text-muted-foreground">{message}</p>
      <Button asChild size="touch" className="w-full">
        <Link href="/settings/accounts">Add an account</Link>
      </Button>
    </div>
  );
}

const CREATE_NEW_SENTINEL = "__create_new__";

function CategorySelect({
  id = "txn-category",
  categories,
  value,
  onChange,
  onRequestCreate,
}: {
  id?: string;
  categories: CategoryRow[];
  value: string;
  onChange: (v: string) => void;
  onRequestCreate: () => void;
}) {
  function handleChange(v: string) {
    if (v === CREATE_NEW_SENTINEL) {
      onRequestCreate();
      return;
    }
    onChange(v);
  }

  return (
    <FormField id={id} label="Category">
      <Select value={value} onValueChange={handleChange}>
        <SelectTrigger id={id} className="w-full min-w-0">
          <SelectValue placeholder="Choose a category" />
        </SelectTrigger>
        <SelectContent>
          {categories.map((c) => (
            <SelectItem key={c.id} value={c.id}>
              {c.name}
            </SelectItem>
          ))}
          <SelectItem value={CREATE_NEW_SENTINEL}>
            <span className="flex items-center gap-1.5 text-primary">
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Create new category
            </span>
          </SelectItem>
        </SelectContent>
      </Select>
    </FormField>
  );
}

function ExpenseIncomeForm({
  kind,
  accounts,
  categories,
  onCategoriesChange,
  onDone,
  initialReceipt,
}: {
  kind: "expense" | "income";
  accounts: AccountRow[];
  categories: CategoryRow[];
  onCategoriesChange: (updated: CategoryRow[]) => void;
  onDone: () => void;
  initialReceipt?: ReceiptExtraction;
}) {
  const [createCatOpen, setCreateCatOpen] = useState(false);
  const [createCategoryForItem, setCreateCategoryForItem] = useState<string | null>(null);
  const [merchantIdentity, setMerchantIdentity] = useState({ merchantId: null as string | null, rawText: initialReceipt?.merchantName ?? "" });
  const [itemized, setItemized] = useState(Boolean(initialReceipt?.items.length));
  const [singleAmountBeforeItems, setSingleAmountBeforeItems] = useState(
    initialReceipt?.amountMinor && initialReceipt.currency ? minorUnitsToDisplay(initialReceipt.amountMinor, initialReceipt.currency) : "",
  );
  const [items, setItems] = useState<Array<{
    key: string;
    name: string;
    brand: string;
    amountText: string;
    amountMinor: number;
    amountError?: string;
    categoryId: string;
  }>>(() => (initialReceipt?.items ?? []).map((item, index) => ({
    key: `receipt-${index}`,
    name: item.name ?? "",
    brand: item.brand ?? "",
    amountText: item.amountMinor === null || !initialReceipt?.currency ? "" : minorUnitsToDisplay(item.amountMinor, initialReceipt.currency),
    amountMinor: initialReceipt?.currency ? item.amountMinor ?? 0 : 0,
    categoryId: categories.find((category) =>
      category.name.toLowerCase() === item.categorySuggestion?.trim().toLowerCase()
    )?.id ?? "",
  })));
  // Phase 28: Credit Card is a valid EXPENSE source but never an income
  // target (a credit card is borrowed credit, not something that receives
  // income) -- filtered here via the shared capability model rather than
  // trusting the caller to have already narrowed `accounts` correctly.
  // Investment is excluded from both by the same model (not a
  // normal-transaction account).
  const eligibleAccounts = filterByCapability(accounts, kind === "expense" ? "expenseSource" : "incomeTarget");
  const receiptCurrency = initialReceipt?.currency;
  const noEligibleAccountsMessage =
    kind === "expense"
      ? "You need a bank, cash, or credit card account to record an expense."
      : "You need a bank or cash account to record income.";
  const schema = kind === "expense" ? createExpenseSchema : createIncomeSchema;
  const {
    register,
    control,
    handleSubmit,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm({
    resolver: zodResolver(schema),
    defaultValues: {
      kind,
      accountId: "",
      categoryId: "",
      amountMinor: receiptCurrency ? initialReceipt?.amountMinor ?? 0 : 0,
      itemName: initialReceipt?.itemName ?? "",
      merchant: initialReceipt?.merchantName ?? "",
      description: "",
      occurredAt: initialReceipt?.occurredAt && /^\d{4}-\d{2}-\d{2}$/.test(initialReceipt.occurredAt)
        ? `${initialReceipt.occurredAt}T00:00` : nowLocalIso(),
    },
  });
  const selectedAccountId = useWatch({ control, name: "accountId" });
  const selectedAccount = eligibleAccounts.find((a) => a.id === selectedAccountId);
  const supportedCurrency = selectedAccount && isSupportedCurrency(selectedAccount.currency) ? selectedAccount.currency : null;
  const amountCurrency = receiptCurrency ?? supportedCurrency ?? "INR";
  const amountLabel = `Amount (${amountCurrency} ${currencySymbol(amountCurrency)})`;
  const money = useMoneyField(initialReceipt?.amountMinor && receiptCurrency ? minorUnitsToDisplay(initialReceipt.amountMinor, receiptCurrency) : "", amountCurrency);
  const prevCurrencyRef = useRef<string | null>(amountCurrency);
  useEffect(() => {
    const previous = prevCurrencyRef.current;
    prevCurrencyRef.current = amountCurrency;
    if (previous === null) return;
    if (previous !== amountCurrency && !receiptCurrency) {
      money.setDisplay("");
      setValue("amountMinor", 0, { shouldValidate: false });
      // Itemized rows are parsed at edit time with the then-current currency;
      // reparse them from their entered text so no stale minor units survive
      // a currency change (mixed-currency total must be impossible).
      setItems((prev) => prev.map((item) => {
        const parsed = item.amountText
          ? parseMoneyInput(item.amountText, amountCurrency)
          : { minor: 0, error: undefined as string | undefined };
        return { ...item, amountMinor: parsed.error ? 0 : parsed.minor, amountError: parsed.error };
      }));
    }
  }, [amountCurrency, receiptCurrency, money.setDisplay, setValue, setItems]);
  const selectedCategoryId = useWatch({ control, name: "categoryId" });
  const categoryIcon = categories.find((c) => c.id === selectedCategoryId)?.icon ?? null;
  const itemTotalMinor = items.reduce((sum, item) => sum + item.amountMinor, 0);
  useEffect(() => {
    if (itemized && kind === "expense") {
      setValue("amountMinor", itemTotalMinor);
      setValue("categoryId", items[0]?.categoryId ?? "");
    }
  }, [itemized, kind, itemTotalMinor, items, setValue]);

  async function onSubmit(data: Extract<CreateTransactionInput, { kind: "expense" | "income" }>) {
    if (selectedAccount && !supportedCurrency) { toastError("This account's currency isn't supported for transaction entry."); return; }
    if (initialReceipt?.currency && selectedAccount?.currency !== initialReceipt.currency) {
      toastError(`Choose an account in ${initialReceipt.currency} to review these extracted amounts.`);
      return;
    }
    if (items.some((i) => i.amountError)) {
      toastError("Fix the invalid item amounts before saving.");
      return;
    }
    const occurredAt = new Date(data.occurredAt).toISOString();
    const result = itemized && kind === "expense"
      ? await (async () => {
          const parsed = createItemizedExpenseSchema.safeParse({
            kind: "expense",
            accountId: data.accountId,
            amountMinor: data.amountMinor,
            itemName: data.itemName || undefined,
            merchant: merchantIdentity.rawText || undefined,
            description: data.description || undefined,
            occurredAt,
            items: items.map(({ name, brand, amountMinor, categoryId }) => ({
              name,
              brand: brand || undefined,
              amountMinor,
              categoryId,
            })),
          });
          if (!parsed.success) {
            toastError(parsed.error.issues[0]?.message ?? "Check the item details.");
            return null;
          }
          return createItemizedTransactionAction(parsed.data);
        })()
      : await createTransactionAction({
          ...data,
          merchant: merchantIdentity.rawText,
          occurredAt,
        });
    if (!result) return;
    if (!result.ok) {
      toastError(result.error.message);
      return;
    }
    // Fire-and-forget merchant link; transaction is valid without it
    if (merchantIdentity.merchantId && result.value.id) {
      void confirmMerchantForTransactionAction(result.value.id, merchantIdentity.merchantId);
    }
    setMerchantIdentity({ merchantId: null, rawText: "" });
    toastConfirmed(kind === "expense" ? "Expense added." : "Income added.");
    onDone();
  }

  if (eligibleAccounts.length === 0) {
    return <NoEligibleAccounts message={noEligibleAccountsMessage} />;
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-4">
      <Controller
        control={control}
        name="accountId"
        render={({ field }) => (
          <AccountSelect
            id="txn-account"
            accounts={eligibleAccounts}
            value={field.value}
            onChange={field.onChange}
            label={kind === "expense" ? "Paid from" : "Received into"}
          />
        )}
      />
      {/*
        Phase 38 §4 fix: the Transfer form already explains what a
        credit-card destination means (a repayment); an expense charged
        TO a credit card had no equivalent note, even though it's the
        same "this changes what you owe, not your cash balance" concept
        (NN/g #2, match system and real world) a first-time user could
        easily misread as spending cash they still have.
      */}
      {kind === "expense" && selectedAccount?.type === "credit_card" ? (
        <p className="text-xs text-muted-foreground">This adds to what you owe on {formatAccountDisplayName(selectedAccount)} -- it doesn&apos;t reduce cash in any other account.</p>
      ) : null}
      {kind === "expense" ? (
        <Button
          type="button"
          variant={itemized ? "secondary" : "outline"}
          size="sm"
          aria-pressed={itemized}
          onClick={() => {
            if (!itemized) {
              setSingleAmountBeforeItems(money.display);
            } else {
              money.setDisplay(singleAmountBeforeItems);
              setValue(
                "amountMinor",
                singleAmountBeforeItems ? parseMoneyInput(singleAmountBeforeItems, selectedAccount?.currency ?? "INR").minor : 0,
              );
            }
            setItemized((value) => !value);
          }}
        >
          {itemized ? "Use single category" : "Add multiple items"}
        </Button>
      ) : null}
      {initialReceipt ? (
        <p className="text-sm text-muted-foreground">
          Review every extracted value before saving. {initialReceipt.amountMinor !== null && initialReceipt.currency
            ? `Receipt total: ${initialReceipt.currency} ${minorUnitsToDisplay(initialReceipt.amountMinor, initialReceipt.currency)}.`
            : "The receipt total or currency could not be verified; enter the correct amounts."}
          {itemized && initialReceipt.currency && initialReceipt.amountMinor !== null && itemTotalMinor !== initialReceipt.amountMinor
            ? " The items do not match that total; check for missing charges or discounts." : ""}
        </p>
      ) : null}
      {itemized && kind === "expense" ? (
        <>
          <input type="hidden" {...register("categoryId")} />
          <FormField id="txn-itemized-total" label={`Purchase total (${selectedAccount?.currency ?? "INR"})`} error={items.some((i) => i.amountError) ? "Fix the invalid item amounts." : errors.amountMinor?.message}>
            <Controller
              control={control}
              name="amountMinor"
              render={() => {
                const formatted = formatMinorUnits(BigInt(itemTotalMinor), selectedAccount?.currency ?? "INR");
                return <Input id="txn-itemized-total" value={`${formatted.symbol}${formatted.integerPart}.${formatted.decimalPart}`} readOnly aria-label="Purchase total" />;
              }}
            />
          </FormField>
          <div className="space-y-3 rounded-xl border border-border/70 p-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-medium">Items</p>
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
                }])}
              >
                <Plus className="mr-1 size-4" aria-hidden="true" /> Add item
              </Button>
            </div>
            {items.length === 0 ? <p className="text-xs text-muted-foreground">Add at least one item to split this purchase by category.</p> : null}
            {errors.categoryId ? <p role="alert" className="text-xs text-destructive">Choose a category for the first item.</p> : null}
            {items.map((item, index) => (
              <div key={item.key} className="grid min-w-0 grid-cols-1 gap-3 rounded-lg bg-muted/40 p-3 sm:grid-cols-2 [&>div]:min-w-0">
                <div className="flex items-center justify-between gap-3 sm:col-span-2">
                  <p className="text-sm font-medium">Product {index + 1}</p>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-11 shrink-0"
                    aria-label={`Remove item ${item.name || index + 1}`}
                    onClick={() => setItems((current) => current.filter((row) => row.key !== item.key))}
                  >
                    <Trash2 className="size-4 text-destructive" aria-hidden="true" />
                  </Button>
                </div>
                <FormField id={`txn-item-${item.key}-name`} label={`Item ${index + 1}`}>
                  <Input
                    id={`txn-item-${item.key}-name`}
                    value={item.name}
                    maxLength={200}
                    placeholder="e.g. Milk"
                    onChange={(event) => setItems((current) => current.map((row) =>
                      row.key === item.key ? { ...row, name: event.target.value } : row,
                    ))}
                  />
                </FormField>
                <FormField id={`txn-item-${item.key}-brand`} label="Brand (optional)">
                  <Input
                    id={`txn-item-${item.key}-brand`}
                    value={item.brand}
                    maxLength={120}
                    placeholder="e.g. Amul"
                    onChange={(event) => setItems((current) => current.map((row) =>
                      row.key === item.key ? { ...row, brand: event.target.value } : row,
                    ))}
                  />
                </FormField>
                <FormField id={`txn-item-${item.key}-amount`} label={`Amount (${selectedAccount?.currency ?? "INR"})`} error={item.amountError}>
                  <Input
                    id={`txn-item-${item.key}-amount`}
                    inputMode="decimal"
                    value={item.amountText}
                    placeholder="0.00"
                    onChange={(event) => {
                      const raw = event.target.value.replace(/[^0-9.]/g, "");
                      const parts = raw.split(".");
                      const normalized = parts.length > 2 ? parts[0] + "." + parts.slice(1).join("") : raw;
                      const parsed = normalized === "" || normalized === "."
                        ? { minor: 0, error: undefined as string | undefined }
                        : parseMoneyInput(normalized, selectedAccount?.currency ?? "INR");
                      setItems((current) => current.map((row) =>
                        row.key === item.key
                          ? { ...row, amountText: normalized, amountMinor: parsed.error ? 0 : parsed.minor, amountError: parsed.error }
                          : row,
                      ));
                    }}
                  />
                </FormField>
                <div className="min-w-0">
                  <div className="min-w-0 flex-1">
                    <CategorySelect
                      id={`txn-item-${item.key}-category`}
                      categories={categories}
                      value={item.categoryId}
                      onChange={(categoryId) => {
                        setItems((current) => current.map((row) =>
                          row.key === item.key ? { ...row, categoryId } : row,
                        ));
                        if (index === 0) setValue("categoryId", categoryId);
                      }}
                      onRequestCreate={() => {
                        setCreateCategoryForItem(item.key);
                        setCreateCatOpen(true);
                      }}
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>
        </>
      ) : (
        <>
          <Controller
            control={control}
            name="categoryId"
            render={({ field }) => (
              <CategorySelect
                categories={categories}
                value={field.value}
                onChange={field.onChange}
                onRequestCreate={() => {
                  setCreateCategoryForItem(null);
                  setCreateCatOpen(true);
                }}
              />
            )}
          />
          <FormField id="txn-amount" label={amountLabel} error={selectedAccount && !supportedCurrency ? "This account's currency isn't supported for transaction entry." : errors.amountMinor?.message}>
            <Controller
              control={control}
              name="amountMinor"
              render={({ field }) => (
                <Input
                  id="txn-amount"
                  inputMode="decimal"
                  disabled={Boolean(selectedAccount) && !supportedCurrency}
                  aria-invalid={Boolean(errors.amountMinor?.message || (selectedAccount && !supportedCurrency))}
                  aria-describedby={errors.amountMinor?.message || (selectedAccount && !supportedCurrency) ? errorId("txn-amount") : undefined}
                  placeholder="500"
                  value={money.display}
                  onChange={(e) => money.onChange(e.target.value, field.onChange)}
                />
              )}
            />
          </FormField>
          <FormField id="txn-item-name" label="Item name (optional)">
            <Input id="txn-item-name" placeholder="Eg: MacBook Pro, Netflix subscription" {...register("itemName")} />
          </FormField>
        </>
      )}
      <FormField id="txn-merchant" label={kind === "expense" ? "Merchant / Store name (optional)" : "Source (optional)"}>
        <MerchantIdentityField
          id="txn-merchant"
          value={merchantIdentity}
          onChange={(v) => { setMerchantIdentity(v); setValue("merchant", v.rawText); }}
          onCreateMerchant={createPrivateMerchantAction}
          placeholder="Eg: Swiggy, Amazon"
          categoryIconName={categoryIcon}
        />
      </FormField>
      <FormField id="txn-note" label="Note (optional)">
        <Textarea id="txn-note" placeholder="Any extra context about this transaction" {...register("description")} />
      </FormField>
      <FormField id="txn-date" label="Date & time" error={errors.occurredAt?.message}>
        <Input id="txn-date" type="datetime-local" aria-describedby={errors.occurredAt ? errorId("txn-date") : undefined} {...register("occurredAt")} />
      </FormField>
      <div className="sticky bottom-0 z-10 border-t border-border bg-popover pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <Button type="submit" size="touch" className="w-full" disabled={isSubmitting}>
          {isSubmitting ? "Adding…" : kind === "expense" ? "Add expense" : "Add income"}
        </Button>
      </div>
      <CreateCategorySheet
        open={createCatOpen}
        onOpenChange={setCreateCatOpen}
        onCreated={(newCat) => {
          onCategoriesChange([...categories, newCat].sort((a, b) => a.name.localeCompare(b.name)));
          if (createCategoryForItem) {
            setItems((current) => current.map((item) =>
              item.key === createCategoryForItem ? { ...item, categoryId: newCat.id } : item,
            ));
            if (items.findIndex((item) => item.key === createCategoryForItem) === 0) setValue("categoryId", newCat.id);
          } else {
            setValue("categoryId", newCat.id);
          }
          setCreateCategoryForItem(null);
          setCreateCatOpen(false);
        }}
      />
    </form>
  );
}

function TransferForm({ accounts, onDone }: { accounts: AccountRow[]; onDone: () => void }) {
  // Phase 28: a credit card can be a transfer DESTINATION (a repayment --
  // reduces credit used) but never a SOURCE (borrowed credit can't fund a
  // transfer out). Investment participates in neither direction -- no
  // Investment<->Bank transfer operation exists in this codebase.
  const fromEligible = filterByCapability(accounts, "transferSource");
  const toEligible = filterByCapability(accounts, "transferDestination");
  const money = useMoneyField();
  const {
    register,
    control,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm({
    resolver: zodResolver(createTransferSchema),
    defaultValues: {
      kind: "transfer" as const,
      fromAccountId: "",
      toAccountId: "",
      amountMinor: 0,
      description: "",
      occurredAt: nowLocalIso(),
    },
  });

  async function onSubmit(data: { fromAccountId: string; toAccountId: string; amountMinor: number; description?: string; occurredAt: string }) {
    const result = await transferAction({ ...data, occurredAt: new Date(data.occurredAt).toISOString() });
    if (!result.ok) {
      toastError(result.error.message);
      return;
    }
    toastConfirmed("Transfer complete.");
    onDone();
  }

  // Only `fromEligible` needs its own zero-account guard: every account
  // type with `transferSource: true` (bank/cash) also has
  // `transferDestination: true`, so `fromEligible` is always a subset of
  // `toEligible` under the current capability model -- a "toEligible is
  // empty but fromEligible isn't" state cannot occur, and guarding for it
  // separately would be dead code.
  if (fromEligible.length === 0) {
    return <NoEligibleAccounts message="You need a bank or cash account to transfer from." />;
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-4">
      <Controller
        control={control}
        name="fromAccountId"
        render={({ field }) => (
          <AccountSelect id="txn-from" accounts={fromEligible} value={field.value} onChange={field.onChange} label="From" />
        )}
      />
      <Controller
        control={control}
        name="toAccountId"
        render={({ field }) => (
          <AccountSelect id="txn-to" accounts={toEligible} value={field.value} onChange={field.onChange} label="To" />
        )}
      />
      {errors.toAccountId ? <p className="text-xs text-destructive" role="alert">{errors.toAccountId.message}</p> : null}
      <p className="text-xs text-muted-foreground">
        Paying off a credit card? Choose it as the destination -- this reduces what you owe, it isn&apos;t counted as separate spending.
      </p>
      <FormField id="txn-transfer-amount" label="Amount (INR ₹)" error={errors.amountMinor?.message}>
        <Controller
          control={control}
          name="amountMinor"
          render={({ field }) => (
            <Input
              id="txn-transfer-amount"
              inputMode="decimal"
              placeholder="1000"
              value={money.display}
              onChange={(e) => money.onChange(e.target.value, field.onChange)}
            />
          )}
        />
      </FormField>
      <FormField id="txn-transfer-note" label="Note (optional)">
        <Input id="txn-transfer-note" placeholder="Eg: Moving to savings" {...register("description")} />
      </FormField>
      <FormField id="txn-transfer-date" label="Date & time">
        <Input id="txn-transfer-date" type="datetime-local" {...register("occurredAt")} />
      </FormField>
      <Button type="submit" size="touch" className="w-full" disabled={isSubmitting}>
        {isSubmitting ? "Transferring…" : "Transfer"}
      </Button>
    </form>
  );
}

export function AddTransactionSheet({
  open,
  onOpenChange,
  onCreated,
  accounts,
  categories: initialCategories,
  initialReceipt,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: () => void;
  accounts: AccountRow[];
  categories: CategoryRow[];
  initialReceipt?: ReceiptExtraction;
}) {
  const [kind, setKind] = useState<"expense" | "income" | "transfer">("expense");
  const [categories, setCategories] = useState<CategoryRow[]>(initialCategories);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="h-dvh w-full overflow-hidden sm:w-full sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>Add transaction</SheetTitle>
          <SheetDescription>Record an expense, income, or transfer between accounts.</SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 space-y-4 overflow-x-hidden overflow-y-auto overscroll-contain px-4">
          <Tabs value={kind} onValueChange={(v) => setKind(v as typeof kind)}>
            <TabsList className="w-full">
              <TabsTrigger value="expense">Expense</TabsTrigger>
              <TabsTrigger value="income">Income</TabsTrigger>
              <TabsTrigger value="transfer">Transfer</TabsTrigger>
            </TabsList>
            <TabsContent value="expense">
              <ExpenseIncomeForm kind="expense" accounts={accounts} categories={categories} onCategoriesChange={setCategories} onDone={onCreated} initialReceipt={initialReceipt} />
            </TabsContent>
            <TabsContent value="income">
              <ExpenseIncomeForm kind="income" accounts={accounts} categories={categories} onCategoriesChange={setCategories} onDone={onCreated} />
            </TabsContent>
            <TabsContent value="transfer">
              <TransferForm accounts={accounts} onDone={onCreated} />
            </TabsContent>
          </Tabs>
        </div>
        <SheetFooter />
      </SheetContent>
    </Sheet>
  );
}
