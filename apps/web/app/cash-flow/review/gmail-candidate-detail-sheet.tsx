"use client";

import { useTransition } from "react";
import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { AlertTriangle, Info } from "lucide-react";
import type { GmailCandidateRow } from "@spencare/domain-application";
import type { AccountRow, CategoryRow } from "@spencare/domain-application";
import { ACCOUNT_TYPE_LABELS, filterByCapability } from "@spencare/domain-core";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { FormField, errorId } from "@/components/spencare/form-field";
import { toastConfirmed, toastError } from "@/lib/toast";
import { formatMinorUnits, currencySymbol } from "@/lib/currency-format";
import { parseMoneyInput, minorUnitsToDisplay } from "@/lib/money-input";
import { acceptGmailCandidateAction, rejectGmailCandidateAction } from "./actions";

const acceptSchema = z.object({
  accountId: z.string().uuid("Select an account."),
  categoryId: z.string().uuid("Select a category."),
  amountDisplay: z.string().min(1, "Enter an amount."),
  occurredAt: z.string().min(1, "Enter a date."),
  merchant: z.string().max(120).optional(),
  description: z.string().max(500).optional(),
});
type AcceptFormValues = z.infer<typeof acceptSchema>;

function formatDate(isoDate: string | null): string {
  if (!isoDate) return new Date().toISOString().slice(0, 10);
  return isoDate.slice(0, 10);
}

function EvidenceRow({ label, value, uncertain }: { label: string; value: string | null; uncertain?: boolean }) {
  if (!value) return null;
  return (
    <div className="flex items-start justify-between gap-4 py-1.5 border-b border-border last:border-0">
      <span className="text-xs text-muted-foreground shrink-0">{label}</span>
      <span className={`text-xs text-right ${uncertain ? "text-amber-700 dark:text-amber-400" : "text-foreground"}`}>
        {value}
        {uncertain ? (
          <AlertTriangle className="ml-1 inline h-3 w-3" aria-label="uncertain" />
        ) : null}
      </span>
    </div>
  );
}

export interface GmailCandidateDetailSheetProps {
  candidate: GmailCandidateRow;
  accounts: AccountRow[];
  categories: CategoryRow[];
  masked?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAccepted: () => void;
  onRejected: () => void;
}

export function GmailCandidateDetailSheet({
  candidate,
  accounts,
  categories,
  masked,
  open,
  onOpenChange,
  onAccepted,
  onRejected,
}: GmailCandidateDetailSheetProps) {
  const isTransfer = candidate.direction === "transfer";
  const isUnknownType = candidate.direction === null;
  const isAcceptable = !isTransfer && !isUnknownType;

  const currency = candidate.currency ?? "INR";
  const symbol = currencySymbol(currency);

  const warnings = candidate.extraction_warnings as Record<string, unknown> | null;
  const warningList: string[] = Array.isArray(warnings?.warnings)
    ? (warnings!.warnings as string[])
    : [];
  // Stored as { amount, occurredAt, instrument, ... } where "present" = confident, anything else = uncertain.
  const uncertainty = (warnings?.uncertainty as Record<string, string> | null) ?? {};
  const isUncertain = (key: string) => !!uncertainty[key] && uncertainty[key] !== "present";

  const capabilityFiltered = isAcceptable
    ? candidate.direction === "income"
      ? filterByCapability(accounts, "incomeTarget")
      : filterByCapability(accounts, "expenseSource")
    : accounts;
  // Also filter by candidate currency when known — saving an INR-extracted amount
  // into a USD account would silently produce a wrong figure (no conversion exists).
  const eligibleAccounts = candidate.currency
    ? capabilityFiltered.filter((a) => a.currency === candidate.currency)
    : capabilityFiltered;

  const defaultAmount =
    candidate.normalized_amount_minor != null
      ? minorUnitsToDisplay(candidate.normalized_amount_minor, currency)
      : "";

  const {
    register,
    control,
    handleSubmit,
    formState: { errors },
  } = useForm<AcceptFormValues>({
    resolver: zodResolver(acceptSchema),
    defaultValues: {
      accountId: candidate.account_id ?? "",
      categoryId: "",
      amountDisplay: defaultAmount,
      occurredAt: formatDate(candidate.normalized_date),
      merchant: candidate.normalized_merchant
        ? candidate.normalized_merchant.replace(/\w\S*/g, (t: string) => t.charAt(0).toUpperCase() + t.slice(1).toLowerCase())
        : "",
      description: "",
    },
  });

  const [submitting, startSubmit] = useTransition();
  const [rejecting, startReject] = useTransition();

  async function onAccept(values: AcceptFormValues) {
    const parsed = parseMoneyInput(values.amountDisplay, currency);
    if (parsed.error) {
      toastError(parsed.error);
      return;
    }
    startSubmit(async () => {
      const result = await acceptGmailCandidateAction({
        candidateId: candidate.id,
        accountId: values.accountId,
        categoryId: values.categoryId,
        amountMinor: parsed.minor,
        occurredAt: values.occurredAt,
        merchant: values.merchant || null,
        description: values.description || null,
      });
      if (result.ok) {
        toastConfirmed("Transaction saved from Gmail.");
        onAccepted();
      } else {
        toastError(result.message ?? "Could not save transaction.");
      }
    });
  }

  async function handleReject() {
    startReject(async () => {
      const result = await rejectGmailCandidateAction(candidate.id);
      if (result.ok) {
        toastConfirmed("Candidate dismissed.");
        onRejected();
      } else {
        toastError(result.message ?? "Could not dismiss candidate.");
      }
    });
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="w-full max-w-md overflow-y-auto"
        aria-label="Gmail candidate details"
      >
        <SheetHeader>
          <SheetTitle>Review detected transaction</SheetTitle>
          <SheetDescription>
            Spenmate detected a possible transaction from a Gmail email. Review the evidence
            and save it as a transaction, or dismiss it.
          </SheetDescription>
        </SheetHeader>

        <div className="space-y-5 py-4">
          {/* Evidence section */}
          <section aria-label="Extracted evidence">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">
              What was detected
            </h3>
            <div className="rounded-md border border-border bg-muted/40 px-3 py-1">
              <EvidenceRow
                label="Amount"
                value={
                  masked
                    ? "••••"
                    : candidate.normalized_amount_minor != null && candidate.currency
                      ? (() => {
                          try {
                            const f = formatMinorUnits(BigInt(candidate.normalized_amount_minor), candidate.currency);
                            return `${f.symbol}${f.integerPart}${f.decimalPart ? `.${f.decimalPart}` : ""}`;
                          } catch {
                            return null;
                          }
                        })()
                      : null
                }
                uncertain={isUncertain("amount")}
              />
              <EvidenceRow
                label="Date"
                value={candidate.normalized_date}
                uncertain={isUncertain("occurredAt")}
              />
              <EvidenceRow
                label="Merchant"
                value={masked ? "••••" : candidate.normalized_merchant}
                uncertain={isUncertain("descriptor")}
              />
              <EvidenceRow
                label="Type"
                value={
                  candidate.direction === "expense"
                    ? "Expense"
                    : candidate.direction === "income"
                      ? "Income"
                      : candidate.direction === "transfer"
                        ? "Transfer / repayment"
                        : "Unknown"
                }
              />
              <EvidenceRow label="Source" value={candidate.sender} />
              <EvidenceRow label="Reference" value={candidate.reference_id} />
              <EvidenceRow
                label="Confidence"
                value={`${Math.round(candidate.confidence_score * 100)}%`}
              />
            </div>
          </section>

          {/* Warnings */}
          {warningList.length > 0 ? (
            <section aria-label="Extraction warnings">
              <div className="rounded-md border border-amber-200 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-900/20">
                <div className="flex items-center gap-2 mb-2">
                  <AlertTriangle className="h-4 w-4 text-amber-700 dark:text-amber-400 shrink-0" aria-hidden />
                  <span className="text-xs font-semibold text-amber-800 dark:text-amber-300">
                    Extraction notes
                  </span>
                </div>
                <ul className="space-y-1 list-disc list-inside">
                  {warningList.map((w) => (
                    <li key={w} className="text-xs text-amber-800 dark:text-amber-300">
                      {humaniseWarning(w)}
                    </li>
                  ))}
                </ul>
              </div>
            </section>
          ) : null}

          {/* Non-acceptable states */}
          {isTransfer ? (
            <div className="rounded-md border border-border bg-muted/40 p-3 flex items-start gap-2">
              <Info className="h-4 w-4 shrink-0 text-muted-foreground mt-0.5" aria-hidden />
              <p className="text-xs text-muted-foreground">
                This looks like a transfer or credit card repayment. Transfers must be added
                manually — open Add Transaction and choose the Transfer tab.
              </p>
            </div>
          ) : isUnknownType ? (
            <div className="rounded-md border border-border bg-muted/40 p-3 flex items-start gap-2">
              <Info className="h-4 w-4 shrink-0 text-muted-foreground mt-0.5" aria-hidden />
              <p className="text-xs text-muted-foreground">
                The type of this transaction could not be determined from the email. Review
                the evidence above and add it manually if needed.
              </p>
            </div>
          ) : null}

          {/* Acceptance form */}
          {isAcceptable ? (
            <form
              id="accept-form"
              onSubmit={handleSubmit(onAccept)}
              className="space-y-4"
              aria-label="Save as transaction"
              noValidate
            >
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Save as transaction
              </h3>

              <FormField id="cf-review-account" label="Account" error={errors.accountId?.message}>
                <Controller
                  name="accountId"
                  control={control}
                  render={({ field }) => (
                    <Select value={field.value} onValueChange={field.onChange}>
                      <SelectTrigger
                        id="cf-review-account"
                        className="w-full"
                        aria-invalid={!!errors.accountId}
                        aria-describedby={errors.accountId ? errorId("cf-review-account") : undefined}
                      >
                        <SelectValue placeholder="Select account" />
                      </SelectTrigger>
                      <SelectContent>
                        {eligibleAccounts.map((a) => (
                          <SelectItem key={a.id} value={a.id}>
                            {a.name} · {ACCOUNT_TYPE_LABELS[a.type]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                />
              </FormField>

              <FormField id="cf-review-category" label="Category" error={errors.categoryId?.message}>
                <Controller
                  name="categoryId"
                  control={control}
                  render={({ field }) => (
                    <Select value={field.value} onValueChange={field.onChange}>
                      <SelectTrigger
                        id="cf-review-category"
                        className="w-full"
                        aria-invalid={!!errors.categoryId}
                        aria-describedby={errors.categoryId ? errorId("cf-review-category") : undefined}
                      >
                        <SelectValue placeholder="Select category" />
                      </SelectTrigger>
                      <SelectContent>
                        {categories.map((c) => (
                          <SelectItem key={c.id} value={c.id}>
                            {c.icon ? `${c.icon} ` : ""}{c.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                />
              </FormField>

              <FormField id="cf-review-amount" label={`Amount (${symbol})`} error={errors.amountDisplay?.message}>
                <Input
                  id="cf-review-amount"
                  inputMode="decimal"
                  aria-invalid={!!errors.amountDisplay}
                  aria-describedby={errors.amountDisplay ? errorId("cf-review-amount") : undefined}
                  {...register("amountDisplay")}
                />
              </FormField>

              <FormField id="cf-review-date" label="Date" error={errors.occurredAt?.message}>
                <Input
                  id="cf-review-date"
                  type="date"
                  aria-invalid={!!errors.occurredAt}
                  aria-describedby={errors.occurredAt ? errorId("cf-review-date") : undefined}
                  {...register("occurredAt")}
                />
              </FormField>

              <FormField id="cf-review-merchant" label="Merchant (optional)">
                <Input id="cf-review-merchant" {...register("merchant")} />
              </FormField>

              <FormField id="cf-review-description" label="Description (optional)">
                <Input id="cf-review-description" {...register("description")} />
              </FormField>
            </form>
          ) : null}
        </div>

        <SheetFooter className="flex-col gap-2 sm:flex-row">
          {isAcceptable ? (
            <Button
              type="submit"
              form="accept-form"
              onClick={() => handleSubmit(onAccept)()}
              disabled={submitting || rejecting}
              className="w-full sm:w-auto"
            >
              {submitting ? "Saving…" : "Save as transaction"}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            onClick={handleReject}
            disabled={submitting || rejecting}
            className="w-full sm:w-auto"
          >
            {rejecting ? "Dismissing…" : "Dismiss"}
          </Button>
          <Button
            type="button"
            variant="ghost"
            onClick={() => onOpenChange(false)}
            disabled={submitting || rejecting}
            className="w-full sm:w-auto"
          >
            Cancel
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

function humaniseWarning(code: string): string {
  const map: Record<string, string> = {
    direction_conflict: "Conflicting signals about whether this is a debit or credit.",
    ambiguous_event_unresolved: "The event type could not be determined with certainty.",
    amount_conflict: "Multiple different amounts were found in this email.",
    upi_weak_evidence: "UPI payment inferred from limited evidence.",
    marketing_with_amount: "Email appears promotional; transaction details may not be real.",
  };
  return map[code] ?? code.replace(/_/g, " ");
}
