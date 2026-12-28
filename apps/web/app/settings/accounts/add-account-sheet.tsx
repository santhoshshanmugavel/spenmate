"use client";

import { useRef, useState, type KeyboardEvent } from "react";
import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  createBankAccountSchema,
  createCashAccountSchema,
  createCreditCardAccountSchema,
  createInvestmentAccountSchema,
  createEpfoAccountSchema,
  type AccountType,
  type CreateAccountInput,
  type CreateEpfoAccountInput,
} from "@spencare/validation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { FormField, errorId, hintId } from "@/components/spencare/form-field";
import { DayOfMonthSelect, dayOfMonthLabel } from "@/components/spencare/day-of-month-select";
import { InstitutionPicker } from "@/components/spencare/institution-picker";
import { CardNetworkSelect } from "@/components/spencare/card-network-select";
import { toastConfirmed, toastError } from "@/lib/toast";
import { parseMoneyInput } from "@/lib/money-input";
import { calculateCreditCardBillCycle, isSameMonthCreditCardBillingConfigValid } from "@spencare/domain-core";
import { createAccountAction, createEpfoAccountAction } from "./actions";
import { ChangeCurrencyDialog } from "./change-currency-dialog";
import { SharedFacilityWizard } from "./shared-facility-wizard";
import type { AccountRow } from "@spencare/domain-application";

const CURRENCIES = ["INR", "USD", "EUR", "GBP"];

/**
 * One shared multi-type Add Account surface with segmented tabs
 * (SP-235: "one shared multi-type 'Add Account' component, not 4 separate
 * modals"). Each tab is its own small react-hook-form instance against a
 * named per-type schema (see accounts.ts's comment on why, vs. fighting
 * RHF against one discriminated-union resolver).
 *
 * Fields deliberately NOT included, documented as scope limitations
 * (Phase 7 reconnaissance): bank "Account type" (Savings/Current).
 * Investment "Investment Type" (Mutual Funds/Stocks/…) -- DD-10 is
 * unresolved, no schema column exists.
 * Credit cards: statement close, payment due day, and explicit due-month
 * relationship when the statement close day is configured.
 */

function todayIsoLocal(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function formatDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

function BillingCyclePreview({
  paymentDueDay,
  statementCloseDay,
  dueDateRelationship,
}: {
  paymentDueDay: number | null;
  statementCloseDay: number | null;
  dueDateRelationship: "same_month" | "following_month" | null;
}) {
  if (paymentDueDay == null) return null;
  if (
    statementCloseDay != null &&
    dueDateRelationship === "same_month" &&
    !isSameMonthCreditCardBillingConfigValid(statementCloseDay, paymentDueDay)
  ) {
    return (
      <p role="alert" className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning">
        This due day cannot follow statement close in every month. Choose the following-month relationship.
      </p>
    );
  }
  const today = todayIsoLocal();
  const snapshot = calculateCreditCardBillCycle(today, {
    billDueDay: paymentDueDay,
    ...(statementCloseDay != null ? { statementCloseDay } : {}),
    ...(dueDateRelationship ? { dueDateRelationship } : {}),
  });
  return (
    <div className="rounded-lg border bg-muted/30 px-3 py-2 text-xs text-muted-foreground space-y-1">
      <div className="flex justify-between">
        <span>Next statement closes</span>
        <span className="font-medium text-foreground">{formatDate(snapshot.openCycle.cycleEnd)}</span>
      </div>
      <div className="flex justify-between">
        <span>Payment due</span>
        <span>{formatDate(snapshot.openCycle.dueDate)}</span>
      </div>
    </div>
  );
}

function useMoneyField(initial = "", currency = "INR") {
  const [display, setDisplay] = useState(initial);
  function onChange(raw: string, set: (minor: number) => void) {
    const cleaned = raw.replace(/[^0-9.]/g, "");
    const parts = cleaned.split(".");
    const normalized = parts.length > 2 ? parts[0] + "." + parts.slice(1).join("") : cleaned;
    setDisplay(normalized);
    if (normalized === "" || normalized === ".") { set(0); return; }
    const { minor } = parseMoneyInput(normalized, currency);
    set(minor);
  }
  return { display, onChange };
}

function BankForm({ onDone }: { onDone: () => void }) {
  const [currencyDialogOpen, setCurrencyDialogOpen] = useState(false);
  const {
    register,
    control,
    watch,
    setValue,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm({
    resolver: zodResolver(createBankAccountSchema),
    defaultValues: { type: "bank" as const, name: "", currency: "INR", balanceMinor: 0, institution: "", last4: "" },
  });
  const currency = watch("currency");
  const money = useMoneyField("", currency);

  async function onSubmit(data: CreateAccountInput) {
    const result = await createAccountAction(data);
    if (!result.ok) {
      toastError(result.error.message);
      return;
    }
    toastConfirmed(`${data.type === "bank" ? "Bank account" : "Account"} added.`);
    onDone();
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-4">
      <FormField id="bank-name" label="Account name" hint="Enter a recognisable name, e.g. HDFC Savings Account or IDFC First Salary Account." error={errors.name?.message}>
        <Input id="bank-name" placeholder="e.g. HDFC Savings Account" aria-invalid={!!errors.name} aria-describedby={[hintId("bank-name"), errors.name ? errorId("bank-name") : undefined].filter(Boolean).join(" ") || undefined} {...register("name")} />
      </FormField>
      <FormField id="bank-institution" label="Institution" required hint="The bank that issues this account — used with the number ending below to match notifications automatically." error={errors.institution?.message}>
        <Controller
          control={control}
          name="institution"
          render={({ field }) => (
            <InstitutionPicker
              id="bank-institution"
              required
              aria-invalid={!!errors.institution}
              aria-describedby={[hintId("bank-institution"), errors.institution ? errorId("bank-institution") : undefined].filter(Boolean).join(" ") || undefined}
              value={field.value ?? ""}
              onChange={field.onChange}
            />
          )}
        />
      </FormField>
      <FormField id="bank-last4" label="Account number ending" required hint="Enter the last 4 digits of your bank account number so Spenmate can identify the correct account when matching bank notifications." error={errors.last4?.message}>
        <Input id="bank-last4" required aria-required="true" type="text" inputMode="numeric" maxLength={4} placeholder="1234" autoComplete="off" aria-invalid={!!errors.last4} aria-describedby={[hintId("bank-last4"), errors.last4 ? errorId("bank-last4") : undefined].filter(Boolean).join(" ")} {...register("last4")} />
      </FormField>
      <FormField id="bank-balance" label={`Available balance (${currency} ₹)`} error={errors.balanceMinor?.message}>
        <Controller
          control={control}
          name="balanceMinor"
          render={({ field }) => (
            <Input id="bank-balance" inputMode="decimal" placeholder="50000" value={money.display} onChange={(e) => money.onChange(e.target.value, field.onChange)} />
          )}
        />
      </FormField>
      <button
        type="button"
        className="-mt-2 text-xs font-medium text-primary hover:underline"
        onClick={() => setCurrencyDialogOpen(true)}
      >
        Change currency
      </button>
      <ChangeCurrencyDialog
        open={currencyDialogOpen}
        onOpenChange={setCurrencyDialogOpen}
        currency={currency}
        onChange={(c) => setValue("currency", c)}
      />
      <p className="text-xs text-muted-foreground">Your financial data stays private and encrypted.</p>
      <Button type="submit" size="touch" className="w-full" disabled={isSubmitting}>
        {isSubmitting ? "Adding…" : "Add account"}
      </Button>
    </form>
  );
}

function CashForm({ onDone }: { onDone: () => void }) {
  const money = useMoneyField();
  const {
    control,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm({
    resolver: zodResolver(createCashAccountSchema),
    defaultValues: { type: "cash" as const, name: "Cash", currency: "INR", balanceMinor: 0 },
  });

  async function onSubmit(data: CreateAccountInput) {
    const result = await createAccountAction(data);
    if (!result.ok) {
      toastError(result.error.message);
      return;
    }
    toastConfirmed("Cash wallet added.");
    onDone();
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-4">
      <FormField id="cash-balance" label="Cash available" error={errors.balanceMinor?.message} hint="Spensa will include this in your total available balance.">
        <Controller
          control={control}
          name="balanceMinor"
          render={({ field }) => (
            <Input id="cash-balance" inputMode="decimal" placeholder="5000" value={money.display} onChange={(e) => money.onChange(e.target.value, field.onChange)} />
          )}
        />
      </FormField>
      <Button type="submit" size="touch" className="w-full" disabled={isSubmitting}>
        {isSubmitting ? "Adding…" : "Add wallet"}
      </Button>
    </form>
  );
}

function IndividualCreditCardForm({ onDone }: { onDone: () => void }) {
  const {
    register,
    control,
    watch,
    setValue,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm({
    resolver: zodResolver(createCreditCardAccountSchema),
    defaultValues: {
      type: "credit_card" as const,
      name: "",
      currency: "INR",
      creditLimitMinor: 0,
      creditUsedMinor: 0,
      statementCloseDay: null,
      paymentDueDay: null,
      dueDateRelationship: "following_month" as const,
      institution: "",
      last4: "",
      cardNetwork: undefined,
    },
  });
  const [currencyDialogOpen, setCurrencyDialogOpen] = useState(false);
  const currency = watch("currency");
  const limitMoney = useMoneyField("", currency);
  const usedMoney = useMoneyField("", currency);

  async function onSubmit(data: CreateAccountInput) {
    const result = await createAccountAction(data);
    if (!result.ok) {
      toastError(result.error.message);
      return;
    }
    toastConfirmed("Credit card added.");
    onDone();
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-4">
      <div className="rounded-lg border border-border bg-muted/20 p-3 text-sm">
        <p className="font-medium">Individual credit limit</p>
        <p className="mt-1 text-xs text-muted-foreground">
          This card owns its own credit limit, outstanding balance and available credit.
        </p>
      </div>
      <FormField id="cc-name" label="Card name" hint="Enter a recognisable name, e.g. HDFC Pixel Pay Credit Card or IDFC First Millennia Credit Card." error={errors.name?.message}>
        <Input id="cc-name" placeholder="e.g. HDFC Pixel Pay Credit Card" aria-invalid={!!errors.name} aria-describedby={[hintId("cc-name"), errors.name ? errorId("cc-name") : undefined].filter(Boolean).join(" ") || undefined} {...register("name")} />
      </FormField>
      <FormField id="cc-institution" label="Institution" required hint="The bank that issues this card — used with the number ending below to match notifications automatically." error={errors.institution?.message}>
        <Controller
          control={control}
          name="institution"
          render={({ field }) => (
            <InstitutionPicker
              id="cc-institution"
              required
              aria-invalid={!!errors.institution}
              aria-describedby={[hintId("cc-institution"), errors.institution ? errorId("cc-institution") : undefined].filter(Boolean).join(" ") || undefined}
              value={field.value ?? ""}
              onChange={field.onChange}
            />
          )}
        />
      </FormField>
      <FormField id="cc-network" label="Card network" required hint="The payment network on the card — Visa, Mastercard, Amex, RuPay, etc." error={errors.cardNetwork?.message}>
        <Controller
          control={control}
          name="cardNetwork"
          render={({ field }) => (
            <CardNetworkSelect
              id="cc-network"
              required
              aria-invalid={!!errors.cardNetwork}
              aria-describedby={[hintId("cc-network"), errors.cardNetwork ? errorId("cc-network") : undefined].filter(Boolean).join(" ") || undefined}
              value={field.value}
              onChange={field.onChange}
            />
          )}
        />
      </FormField>
      <FormField id="cc-last4" label="Card number ending" required hint="Enter the last 4 digits of your credit card so Spenmate can identify the correct card when matching card notifications." error={errors.last4?.message}>
        <Input id="cc-last4" required aria-required="true" type="text" inputMode="numeric" maxLength={4} placeholder="1234" autoComplete="off" aria-invalid={!!errors.last4} aria-describedby={[hintId("cc-last4"), errors.last4 ? errorId("cc-last4") : undefined].filter(Boolean).join(" ")} {...register("last4")} />
      </FormField>
      <FormField id="cc-limit" label={`Total credit limit (${currency} ₹)`} error={errors.creditLimitMinor?.message}>
        <Controller
          control={control}
          name="creditLimitMinor"
          render={({ field }) => (
            <Input id="cc-limit" inputMode="decimal" placeholder="100000" value={limitMoney.display} onChange={(e) => limitMoney.onChange(e.target.value, field.onChange)} />
          )}
        />
      </FormField>
      <button
        type="button"
        className="-mt-2 text-xs font-medium text-primary hover:underline"
        onClick={() => setCurrencyDialogOpen(true)}
      >
        Change currency
      </button>
      <ChangeCurrencyDialog
        open={currencyDialogOpen}
        onOpenChange={setCurrencyDialogOpen}
        currency={currency}
        onChange={(c) => setValue("currency", c)}
      />
      <FormField id="cc-used" label="Current outstanding balance" error={errors.creditUsedMinor?.message} hint="Spensa uses this to track credit usage and spending.">
        <Controller
          control={control}
          name="creditUsedMinor"
          render={({ field }) => (
            <Input id="cc-used" inputMode="decimal" placeholder="20000" value={usedMoney.display} onChange={(e) => usedMoney.onChange(e.target.value, field.onChange)} />
          )}
        />
      </FormField>
      <Controller
        control={control}
        name="statementCloseDay"
        render={({ field }) => (
          <FormField
            id="cc-statement-close-day"
            label="Statement generation day"
            error={errors.statementCloseDay?.message}
            hint="The statement includes card purchases through this billing-cycle cutoff."
          >
            <DayOfMonthSelect
              id="cc-statement-close-day"
              value={field.value ?? null}
              onChange={field.onChange}
              placeholder="Same as payment due day"
            />
          </FormField>
        )}
      />
      <Controller
        control={control}
        name="paymentDueDay"
        render={({ field }) => (
          <>
            <FormField
              id="cc-bill-due-day"
              label="Payment due day"
              error={errors.paymentDueDay?.message}
              hint={field.value ? `Every month on the ${dayOfMonthLabel(field.value)}` : "Leave unset if you don't know your payment due date yet."}
            >
              <DayOfMonthSelect
                id="cc-bill-due-day"
                value={field.value ?? null}
                onChange={field.onChange}
                placeholder="Not set"
              />
            </FormField>
          </>
        )}
      />
      {watch("statementCloseDay") != null ? (
        <Controller
          control={control}
          name="dueDateRelationship"
          render={({ field }) => (
            <FormField id="cc-due-relationship" label="Payment due relationship">
              <Select value={field.value ?? "following_month"} onValueChange={field.onChange}>
                <SelectTrigger id="cc-due-relationship"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="same_month">Same calendar month</SelectItem>
                  <SelectItem value="following_month">Following calendar month</SelectItem>
                </SelectContent>
              </Select>
            </FormField>
          )}
        />
      ) : null}
      <BillingCyclePreview
        paymentDueDay={watch("paymentDueDay") ?? null}
        statementCloseDay={watch("statementCloseDay") ?? null}
        dueDateRelationship={watch("dueDateRelationship") ?? null}
      />
      <Button type="submit" size="touch" className="w-full" disabled={isSubmitting}>
        {isSubmitting ? "Adding…" : "Add card"}
      </Button>
    </form>
  );
}

function CreditCardForm({ onDone, paymentSourceAccounts }: { onDone: () => void; paymentSourceAccounts: AccountRow[] }) {
  const [mode, setMode] = useState<"individual" | "shared">("individual");
  const individualRef = useRef<HTMLButtonElement>(null);
  const sharedRef = useRef<HTMLButtonElement>(null);
  const optionClass = (active: boolean) =>
    [
      "rounded-lg border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
      active ? "border-primary bg-primary/5" : "border-border hover:bg-accent/50",
    ].join(" ");

  function selectMode(next: "individual" | "shared") {
    setMode(next);
    (next === "individual" ? individualRef : sharedRef).current?.focus();
  }

  // WAI-ARIA radiogroup keyboard pattern: with exactly two options, any
  // arrow key just toggles between them (both "next" and "previous" land on
  // the other option) -- the roving tabIndex below keeps only the selected
  // button a Tab stop, matching this pattern's single-Tab-stop convention.
  function handleRadioKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
    if (e.key === "ArrowRight" || e.key === "ArrowDown" || e.key === "ArrowLeft" || e.key === "ArrowUp") {
      e.preventDefault();
      selectMode(mode === "individual" ? "shared" : "individual");
    }
  }

  return (
    <div className="space-y-4">
      <div role="radiogroup" aria-label="Credit card type" className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <button
          ref={individualRef}
          type="button"
          role="radio"
          aria-checked={mode === "individual"}
          tabIndex={mode === "individual" ? 0 : -1}
          onClick={() => selectMode("individual")}
          onKeyDown={handleRadioKeyDown}
          className={optionClass(mode === "individual")}
        >
          <span className="block text-sm font-medium">Individual credit card</span>
          <span className="mt-0.5 block text-xs text-muted-foreground">One card with its own credit limit.</span>
        </button>
        <button
          ref={sharedRef}
          type="button"
          role="radio"
          aria-checked={mode === "shared"}
          tabIndex={mode === "shared" ? 0 : -1}
          onClick={() => selectMode("shared")}
          onKeyDown={handleRadioKeyDown}
          className={optionClass(mode === "shared")}
        >
          <span className="block text-sm font-medium">Shared credit facility</span>
          <span className="mt-0.5 block text-xs text-muted-foreground">Several cards share one limit. Each keeps its own outstanding and billing cycle.</span>
        </button>
      </div>
      {mode === "individual"
        ? <IndividualCreditCardForm onDone={onDone} />
        : <SharedFacilityWizard paymentSourceAccounts={paymentSourceAccounts} onDone={onDone} />}
    </div>
  );
}

function InvestmentForm({ onDone }: { onDone: () => void }) {
  const {
    register,
    control,
    watch: watchInv,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm({
    resolver: zodResolver(createInvestmentAccountSchema),
    defaultValues: { type: "investment" as const, name: "", currency: "INR", marketValueMinor: 0 },
  });
  const invCurrency = watchInv("currency");
  const money = useMoneyField("", invCurrency);

  async function onSubmit(data: CreateAccountInput) {
    const result = await createAccountAction(data);
    if (!result.ok) {
      toastError(result.error.message);
      return;
    }
    toastConfirmed("Investment added.");
    onDone();
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-4">
      <p className="text-sm font-medium text-foreground">You can track only how much you have invested.</p>
      <FormField id="inv-name" label="Where do you invest?" error={errors.name?.message}>
        <Input id="inv-name" placeholder="Eg: Zerodha, Groww, Kuvera, gold…" aria-invalid={!!errors.name} aria-describedby={errors.name ? errorId("inv-name") : undefined} {...register("name")} />
      </FormField>
      <FormField id="inv-currency" label="Currency" error={errors.currency?.message}>
        <Controller
          control={control}
          name="currency"
          render={({ field }) => (
            <Select value={field.value} onValueChange={field.onChange}>
              <SelectTrigger id="inv-currency"><SelectValue /></SelectTrigger>
              <SelectContent>
                {CURRENCIES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
        />
      </FormField>
      <FormField id="inv-value" label="Current value" error={errors.marketValueMinor?.message} hint="Spensa uses this to calculate your total net worth.">
        <Controller
          control={control}
          name="marketValueMinor"
          render={({ field }) => (
            <Input id="inv-value" inputMode="decimal" placeholder="100000" value={money.display} onChange={(e) => money.onChange(e.target.value, field.onChange)} />
          )}
        />
      </FormField>
      <Button type="submit" size="touch" className="w-full" disabled={isSubmitting}>
        {isSubmitting ? "Adding…" : "Add investment"}
      </Button>
    </form>
  );
}

/**
 * EPFO account form.
 *
 * Progressive-disclosure Phase 3: this surface collects only the four
 * core fields the spec names (name, current balance, balance as-of,
 * source). Optional employment + contribution-profile setup lives on
 * the Account Details page after the account exists -- not here, to
 * keep the initial surface short.
 *
 * Only Manual source is offered. The passbook import option is not
 * rendered because the import pipeline does not exist yet (Phase 6);
 * the spec forbids showing a fake import choice.
 */
function EpfoForm({ onDone }: { onDone: () => void }) {
  const {
    register,
    control,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm({
    resolver: zodResolver(createEpfoAccountSchema),
    defaultValues: {
      name: "EPFO",
      currency: "INR",
      openingBalanceMinor: 0,
      asOf: new Date().toISOString(),
    },
  });
  const money = useMoneyField("", "INR");

  async function onSubmit(data: CreateEpfoAccountInput) {
    const result = await createEpfoAccountAction(data);
    if (!result.ok) {
      toastError(result.error.message);
      return;
    }
    toastConfirmed("EPFO account added.");
    onDone();
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-4">
      <p className="text-sm font-medium text-foreground">
        Track your EPFO wealth across employers in one place.
      </p>
      <p className="text-xs text-muted-foreground">
        EPFO value is not the same as immediately spendable cash. You can add employer and expected
        contribution details after creating the account.
      </p>
      <FormField id="epfo-name" label="Account name" error={errors.name?.message}>
        <Input
          id="epfo-name"
          placeholder="EPFO"
          aria-invalid={!!errors.name}
          aria-describedby={errors.name ? errorId("epfo-name") : undefined}
          {...register("name")}
        />
      </FormField>
      <FormField
        id="epfo-balance"
        label="Current balance"
        hint="Latest value from your EPFO passbook or UAN portal."
        error={errors.openingBalanceMinor?.message}
      >
        <Controller
          control={control}
          name="openingBalanceMinor"
          render={({ field }) => (
            <Input
              id="epfo-balance"
              inputMode="decimal"
              placeholder="842500"
              value={money.display}
              onChange={(e) => money.onChange(e.target.value, field.onChange)}
            />
          )}
        />
      </FormField>
      <FormField id="epfo-as-of" label="Balance as of" error={errors.asOf?.message}>
        <Controller
          control={control}
          name="asOf"
          render={({ field }) => (
            <Input
              id="epfo-as-of"
              type="date"
              value={field.value?.slice(0, 10) ?? ""}
              onChange={(e) => {
                const v = e.target.value;
                field.onChange(v ? new Date(v + "T00:00:00Z").toISOString() : "");
              }}
            />
          )}
        />
      </FormField>
      <FormField id="epfo-source" label="Source" hint="Only manual entry is supported today.">
        <Select value="manual" disabled>
          <SelectTrigger id="epfo-source"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="manual">Manual</SelectItem>
          </SelectContent>
        </Select>
      </FormField>
      <Button type="submit" size="touch" className="w-full" disabled={isSubmitting}>
        {isSubmitting ? "Adding…" : "Add EPFO account"}
      </Button>
    </form>
  );
}

export function AddAccountSheet({
  open,
  onOpenChange,
  onCreated,
  paymentSourceAccounts = [],
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: () => void;
  paymentSourceAccounts?: AccountRow[];
}) {
  const [type, setType] = useState<AccountType>("bank");

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent>
        <SheetHeader>
          <SheetTitle>Add account</SheetTitle>
          <SheetDescription>Manually add a bank account, credit card, cash wallet, investment, or EPFO.</SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pb-4">
          <Tabs value={type} onValueChange={(v) => setType(v as AccountType)}>
            <TabsList className="w-full">
              <TabsTrigger value="bank">Bank</TabsTrigger>
              <TabsTrigger value="credit_card">Credit card</TabsTrigger>
              <TabsTrigger value="cash">Cash</TabsTrigger>
              <TabsTrigger value="investment">Investment</TabsTrigger>
              <TabsTrigger value="epfo">EPFO</TabsTrigger>
            </TabsList>
          </Tabs>
          {type === "bank" ? <BankForm key="bank" onDone={onCreated} /> : null}
          {type === "cash" ? <CashForm key="cash" onDone={onCreated} /> : null}
          {type === "credit_card" ? <CreditCardForm key="credit_card" onDone={onCreated} paymentSourceAccounts={paymentSourceAccounts} /> : null}
          {type === "investment" ? <InvestmentForm key="investment" onDone={onCreated} /> : null}
          {type === "epfo" ? <EpfoForm key="epfo" onDone={onCreated} /> : null}
        </div>
        <SheetFooter />
      </SheetContent>
    </Sheet>
  );
}
