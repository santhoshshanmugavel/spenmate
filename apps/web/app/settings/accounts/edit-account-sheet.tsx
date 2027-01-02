"use client";

import { useRef, useState } from "react";
import { Controller, useForm, type Control, type FieldErrors } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { updateAccountSchema, type UpdateAccountInput } from "@spencare/validation";
import type { AccountRow } from "@spencare/domain-application";
import { calculateCreditCardBillCycle, formatAccountDisplayName, isSameMonthCreditCardBillingConfigValid } from "@spencare/domain-core";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { FormField, errorId, hintId } from "@/components/spencare/form-field";
import { DayOfMonthSelect, dayOfMonthLabel } from "@/components/spencare/day-of-month-select";
import { InstitutionPicker, type InstitutionPickerHandle } from "@/components/spencare/institution-picker";
import { CardNetworkSelect } from "@/components/spencare/card-network-select";
import { toastConfirmed, toastError } from "@/lib/toast";
import { parseMoneyInput, minorUnitsToDisplay } from "@/lib/money-input";
import {
  updateAccountAction,
  correctAccountBalanceAction,
  updateCreditUsedAction,
  updateInvestmentMarketValueAction,
  setCardPaymentAccountAction,
  removeCardPaymentAccountAction,
} from "./actions";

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

function CreditCardBillingFields({
  control,
  errors,
}: {
  control: Control<UpdateAccountInput>;
  errors: FieldErrors<UpdateAccountInput>;
}) {
  return (
    <>
      <Controller
        control={control}
        name="statementCloseDay"
        render={({ field }) => (
          <FormField
            id="edit-statement-close-day"
            label="Statement generation day"
            error={errors.statementCloseDay?.message}
            hint="Purchases through this day belong to the statement. Leave unset to close on the payment due day."
          >
            <DayOfMonthSelect
              id="edit-statement-close-day"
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
              id="edit-bill-due-day"
              label="Payment due day"
              error={errors.paymentDueDay?.message}
              hint={field.value ? `Every month on the ${dayOfMonthLabel(field.value)}` : "Leave unset if you don't know your payment due date yet."}
            >
              <DayOfMonthSelect
                id="edit-bill-due-day"
                value={field.value ?? null}
                onChange={field.onChange}
                placeholder="Not set"
              />
            </FormField>
          </>
        )}
      />
      <Controller
        control={control}
        name="dueDateRelationship"
        render={({ field }) => (
          <FormField id="edit-due-relationship" label="Payment due relationship" hint="Used only when a separate statement generation day is set.">
            <Select value={field.value ?? "following_month"} onValueChange={field.onChange}>
              <SelectTrigger id="edit-due-relationship"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="same_month">Same calendar month</SelectItem>
                <SelectItem value="following_month">Following calendar month</SelectItem>
              </SelectContent>
            </Select>
          </FormField>
        )}
      />
    </>
  );
}

type FinancialFieldKind = "balanceMinor" | "creditUsedMinor" | "marketValueMinor";

/**
 * Financial value field metadata. The value is tracked in separate state (not via
 * react-hook-form) because updateAccountSchema is metadata-only after the Phase H
 * security baseline; financial corrections go through dedicated SECURITY DEFINER RPCs.
 *
 * Returns null for account types that have a dedicated correction UI (EPFO). Those
 * types must not use the generic correct_account_balance RPC, whose balance_minor
 * write would diverge from the ledger-derived Net Worth figure.
 */
function valueFieldFor(account: AccountRow): { kind: FinancialFieldKind; label: string; initial: number } | null {
  if (account.type === "credit_card") {
    return { kind: "creditUsedMinor", label: "Current outstanding balance", initial: account.card_debt_minor ?? 0 };
  }
  if (account.type === "investment") {
    return { kind: "marketValueMinor", label: "Current value", initial: account.market_value_minor ?? 0 };
  }
  if (account.type === "epfo") {
    return null;
  }
  return { kind: "balanceMinor", label: account.type === "cash" ? "Cash available" : "Available balance", initial: account.balance_minor };
}

export function EditAccountSheet({
  account,
  open,
  onOpenChange,
  onSaved,
  bankAccounts = [],
  currentPaymentAccountId = null,
}: {
  account: AccountRow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
  /** Bank + cash accounts available as payment sources (only relevant for credit cards). */
  bankAccounts?: AccountRow[];
  /** Currently configured payment source account id for this credit card, if any. */
  currentPaymentAccountId?: string | null;
}) {
  const valueField = valueFieldFor(account);
  const [financialMinor, setFinancialMinor] = useState<number>(valueField?.initial ?? 0);
  const [display, setDisplay] = useState(minorUnitsToDisplay(valueField?.initial ?? 0, account.currency));
  const [financialError, setFinancialError] = useState("");
  const financialRef = useRef<HTMLInputElement>(null);
  const [selectedPaymentAccountId, setSelectedPaymentAccountId] = useState<string>(
    currentPaymentAccountId ?? "__none__",
  );
  const hasIdentityFields = account.type === "bank" || account.type === "credit_card";
  // Captured at mount so dirty comparison is stable for the form's lifetime.
  const initialInstitution = account.institution ?? "";
  const initialLast4 = account.last4 ?? "";
  const [institution, setInstitution] = useState(initialInstitution);
  const [institutionError, setInstitutionError] = useState("");
  const [last4, setLast4] = useState(initialLast4);
  const [last4Error, setLast4Error] = useState("");
  // Institution/last4 live outside react-hook-form, so RHF's own
  // shouldFocusError (which moves focus to the first invalid *registered*
  // field after a failed submit, e.g. `name`) never sees them. These refs
  // let onSubmit move focus itself on the branches below, matching the
  // behavior RHF would have given these fields had they been registered.
  const institutionRef = useRef<InstitutionPickerHandle>(null);
  const last4Ref = useRef<HTMLInputElement>(null);
  const initialCardNetwork = account.type === "credit_card" ? (account.card_network ?? "") : "";
  const [cardNetwork, setCardNetwork] = useState(initialCardNetwork);
  const [cardNetworkError, setCardNetworkError] = useState("");
  const {
    register,
    control,
    watch,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm({
    resolver: zodResolver(updateAccountSchema),
    defaultValues: {
      name: account.name,
      ...(account.type === "credit_card" ? {
        paymentDueDay: account.payment_due_day ?? null,
        statementCloseDay: account.statement_close_day ?? null,
        dueDateRelationship: account.due_date_relationship ?? "following_month" as const,
      } : {}),
    },
  });

  async function onSubmit(data: UpdateAccountInput) {
    // Institution and last4 are managed outside RHF/zodResolver (controlled state).
    // Dirty tracking: compare current value against value at form mount to distinguish
    // "user did not touch this field" (omit → DB preserves existing) from
    // "user cleared an existing value" (send null → DB clears to NULL) and
    // "user entered a new value" (send the value → DB updates).
    const cleanInstitution = institution.trim();
    const cleanLast4 = last4.trim();
    const institutionDirty = institution !== initialInstitution;
    const last4Dirty = last4 !== initialLast4;

    // Validate only when dirty and non-empty (empty dirty = intentional clear → valid)
    if (institutionDirty && cleanInstitution && cleanInstitution.length > 100) {
      setInstitutionError("Institution name is too long.");
      institutionRef.current?.focus();
      return;
    }
    if (last4Dirty && cleanLast4 && !/^[0-9]{4}$/.test(cleanLast4)) {
      setLast4Error("Enter exactly 4 digits (numbers only, no spaces).");
      last4Ref.current?.focus();
      return;
    }
    setInstitutionError("");
    setLast4Error("");

    // A parse failure returns minor: 0 as a fallback, not a valid correction.
    // Validate before even the metadata write so an invalid card outstanding
    // cannot partially save the form or silently zero the card's debt.
    if (account.type === "credit_card") {
      const { error } = parseMoneyInput(display, account.currency);
      if (error) {
        setFinancialError(error);
        financialRef.current?.focus();
        return;
      }
    }

    // Build identity patch: only include fields the user actually changed.
    // Sending undefined omits the field from the SQL UPDATE (DB column untouched).
    // Sending null explicitly sets the column to NULL (intentional clear).
    const cardNetworkDirty = cardNetwork !== initialCardNetwork;
    const identityPatch: { institution?: string | null; last4?: string | null; cardNetwork?: import("@spencare/validation").CardNetworkValue | null } = {};
    if (hasIdentityFields) {
      if (institutionDirty) identityPatch.institution = cleanInstitution || null;
      if (last4Dirty) identityPatch.last4 = cleanLast4 || null;
      if (cardNetworkDirty && account.type === "credit_card") identityPatch.cardNetwork = (cardNetwork || null) as import("@spencare/validation").CardNetworkValue | null;
    }

    // 1. Metadata update (name, billing days, identity)
    const result = await updateAccountAction(account.id, { ...data, ...identityPatch });
    if (!result.ok) {
      // Field-associated, like the institution length check above (SC 3.3.1) --
      // a toast alone isn't programmatically linked to the Institution/last4 input.
      // The DB trigger can be raised by clearing either field independently, so route
      // the error to whichever field(s) the user actually touched this submit.
      if (result.error.code === "invalid_account_identity") {
        if (institutionDirty) setInstitutionError(result.error.message);
        if (last4Dirty) setLast4Error(result.error.message);
        if (!institutionDirty && !last4Dirty) setInstitutionError(result.error.message);
        // Mirror RHF's shouldFocusError ordering: focus the first invalid
        // field in field order (institution, then last4).
        if (institutionDirty || (!institutionDirty && !last4Dirty)) institutionRef.current?.focus();
        else last4Ref.current?.focus();
        return;
      }
      toastError(result.error.message);
      return;
    }

    // 2. Financial correction via dedicated SECURITY DEFINER RPC (only if value changed).
    // EPFO accounts have no valueField here — their balance is ledger-derived and
    // corrected through the EPFO account details sheet.
    if (valueField !== null && financialMinor !== valueField.initial) {
      let financialResult: { ok: boolean; error?: { message: string } };
      if (valueField.kind === "creditUsedMinor") {
        financialResult = await updateCreditUsedAction(account.id, financialMinor);
      } else if (valueField.kind === "marketValueMinor") {
        financialResult = await updateInvestmentMarketValueAction(account.id, financialMinor);
      } else {
        financialResult = await correctAccountBalanceAction(account.id, financialMinor);
      }
      if (!financialResult.ok) {
        toastError(financialResult.error?.message ?? "Couldn't save the balance. Try again.");
        return;
      }
    }

    // 3. For credit cards: save/remove payment source alongside the account update.
    if (account.type === "credit_card") {
      if (selectedPaymentAccountId && selectedPaymentAccountId !== "__none__") {
        if (selectedPaymentAccountId !== currentPaymentAccountId) {
          const psResult = await setCardPaymentAccountAction(account.id, selectedPaymentAccountId);
          if (!psResult.ok) {
            toastError(psResult.error.message);
            return;
          }
        }
      } else if (currentPaymentAccountId && selectedPaymentAccountId === "__none__") {
        const rmResult = await removeCardPaymentAccountAction(account.id);
        if (!rmResult.ok) {
          toastError(rmResult.error.message);
          return;
        }
      }
    }

    toastConfirmed("Account updated.");
    onSaved();
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent>
        <SheetHeader>
          <SheetTitle>Edit account</SheetTitle>
          <SheetDescription>Update {account.name}&apos;s name or value.</SheetDescription>
        </SheetHeader>
        <form onSubmit={handleSubmit(onSubmit)} noValidate className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pb-4">
            <FormField id="edit-name" label="Account or card name" error={errors.name?.message}>
              <Input
                id="edit-name"
                aria-invalid={!!errors.name}
                aria-describedby={errors.name ? errorId("edit-name") : undefined}
                {...register("name")}
              />
            </FormField>
            {hasIdentityFields ? (
              <>
                <FormField
                  id="edit-institution"
                  label="Institution"
                  error={institutionError || undefined}
                  hint={
                    account.type === "credit_card"
                      ? "Helps identify the correct card when matching card notifications."
                      : "Helps identify the correct account when matching bank notifications."
                  }
                >
                  <InstitutionPicker
                    ref={institutionRef}
                    id="edit-institution"
                    placeholder={account.type === "credit_card" ? "e.g. HDFC, ICICI, SBI Cards" : "e.g. HDFC Bank, SBI, Axis Bank"}
                    value={institution}
                    onChange={(v) => { setInstitution(v); setInstitutionError(""); }}
                    aria-invalid={!!institutionError}
                    aria-describedby={[
                      hintId("edit-institution"),
                      institutionError ? errorId("edit-institution") : undefined,
                    ].filter(Boolean).join(" ") || undefined}
                  />
                </FormField>
                <FormField
                  id="edit-last4"
                  label={account.type === "credit_card" ? "Card number ending" : "Account number ending"}
                  error={last4Error || undefined}
                  hint={
                    account.type === "credit_card"
                      ? "Enter the last 4 digits of your credit card so Spenmate can identify the correct card when matching card notifications."
                      : "Enter the last 4 digits of your bank account number so Spenmate can identify the correct account when matching bank notifications."
                  }
                >
                  <Input
                    id="edit-last4"
                    ref={last4Ref}
                    type="text"
                    inputMode="numeric"
                    maxLength={4}
                    placeholder="1234"
                    autoComplete="off"
                    value={last4}
                    onChange={(e) => { setLast4(e.target.value); setLast4Error(""); }}
                    aria-invalid={!!last4Error}
                    aria-describedby={[
                      hintId("edit-last4"),
                      last4Error ? errorId("edit-last4") : undefined,
                    ].filter(Boolean).join(" ") || undefined}
                  />
                </FormField>
                {account.type === "credit_card" && (
                  <FormField
                    id="edit-card-network"
                    label="Card network"
                    error={cardNetworkError || undefined}
                    hint="The payment network on the card — Visa, Mastercard, Amex, RuPay, etc."
                  >
                    <CardNetworkSelect
                      id="edit-card-network"
                      aria-invalid={!!cardNetworkError}
                      aria-describedby={[
                        hintId("edit-card-network"),
                        cardNetworkError ? errorId("edit-card-network") : undefined,
                      ].filter(Boolean).join(" ") || undefined}
                      value={cardNetwork}
                      onChange={(v) => { setCardNetwork(v); setCardNetworkError(""); }}
                    />
                  </FormField>
                )}
              </>
            ) : null}
            {valueField !== null && (
              <FormField id="edit-value" label={valueField.label} error={financialError || undefined}>
                <Input
                  id="edit-value"
                  ref={financialRef}
                  inputMode="decimal"
                  aria-invalid={account.type === "credit_card" ? !!financialError : undefined}
                  aria-describedby={financialError ? errorId("edit-value") : undefined}
                  value={display}
                  onChange={(e) => {
                    const raw = e.target.value;
                    const cleaned = raw.replace(/[^0-9.]/g, "");
                    const parts = cleaned.split(".");
                    const normalized = parts.length > 2 ? parts[0] + "." + parts.slice(1).join("") : cleaned;
                    setDisplay(normalized);
                    if (account.type === "credit_card") {
                      const { minor, error } = parseMoneyInput(normalized, account.currency);
                      setFinancialError(error ?? "");
                      if (!error) setFinancialMinor(minor);
                      return;
                    }
                    if (normalized === "" || normalized === ".") { setFinancialMinor(0); return; }
                    const { minor } = parseMoneyInput(normalized, account.currency);
                    setFinancialMinor(minor);
                  }}
                />
              </FormField>
            )}
            {account.type === "credit_card" ? (
              <>
                <CreditCardBillingFields control={control} errors={errors} />
                <BillingCyclePreview
                  paymentDueDay={watch("paymentDueDay") ?? null}
                  statementCloseDay={watch("statementCloseDay") ?? null}
                  dueDateRelationship={watch("dueDateRelationship") ?? null}
                />
              </>
            ) : null}
            {account.type === "credit_card" && bankAccounts.length > 0 ? (
              <FormField
                id="edit-payment-source"
                label="Pay from account"
                hint="Spenmate reserves this card's balance from your bank account so you don't accidentally spend money you owe. No money is moved."
              >
                <Select value={selectedPaymentAccountId} onValueChange={setSelectedPaymentAccountId}>
                  <SelectTrigger id="edit-payment-source">
                    <SelectValue placeholder="Not configured" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">Not configured</SelectItem>
                    {bankAccounts.map((ba) => (
                      <SelectItem key={ba.id} value={ba.id}>
                        {formatAccountDisplayName(ba)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormField>
            ) : null}
          </div>
          <SheetFooter>
            <Button type="submit" size="touch" className="w-full" disabled={isSubmitting}>
              {isSubmitting ? "Saving…" : "Save changes"}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
