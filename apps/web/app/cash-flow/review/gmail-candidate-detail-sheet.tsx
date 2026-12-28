"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { AlertTriangle, Info, ShieldAlert } from "lucide-react";
import { ACCOUNT_TYPE_LABELS, filterByCapability, Money as DomainMoney } from "@spencare/domain-core";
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
import { Money } from "@/components/spencare/money";
import { toastConfirmed } from "@/lib/toast";
import { currencySymbol } from "@/lib/currency-format";
import { parseMoneyInput, minorUnitsToDisplay } from "@/lib/money-input";
import { acceptGmailCandidateAction, rejectGmailCandidateAction, recordIdentifierSeparationAction, type AcceptGmailCandidateActionResult } from "./actions";
import { ReviewActionError } from "./review-action-error";
import {
  formatGmailReviewDate,
  type GmailReviewAccountOption,
  type GmailReviewCandidateView,
  type GmailReviewCategoryOption,
} from "./gmail-review-view";

const acceptBaseFields = {
  accountId: z.string().uuid("Select an account."),
  categoryId: z.string().uuid("Select a category."),
  amountDisplay: z.string(),
  occurredAt: z.string().min(1, "Enter a date."),
  merchant: z.string().max(120, "Merchant must be 120 characters or fewer.").optional(),
  description: z.string().max(500, "Description must be 500 characters or fewer.").optional(),
};
// Amount validation needs the candidate's currency (for fraction-digit rules),
// so the schema is built per-render rather than once at module scope. This
// also moves parseMoneyInput's error into RHF's error state so it renders
// inline (aria-invalid/aria-describedby) instead of a toast the input itself
// never references.
function makeAcceptSchema(currency: string) {
  return z.object({
    ...acceptBaseFields,
    amountDisplay: z
      .string()
      .min(1, "Enter an amount.")
      .superRefine((value, ctx) => {
        const parsed = parseMoneyInput(value, currency);
        if (parsed.error) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, message: parsed.error });
        }
      }),
  });
}
// While Privacy Mode is on the client does not receive the real amount or
// merchant; the masked form intentionally submits without them and the server
// resolves the canonical values from the owned candidate row.
function makeMaskedAcceptSchema() {
  return z.object(acceptBaseFields);
}
type AcceptFormValues = z.infer<ReturnType<typeof makeAcceptSchema>>;

function formatDate(isoDate: string | null): string {
  if (!isoDate) return new Date().toISOString().slice(0, 10);
  return isoDate.slice(0, 10);
}

function EvidenceRow({
  label,
  value,
  uncertain,
  valueAriaLabel,
}: {
  label: string;
  value: string | null;
  uncertain?: boolean;
  valueAriaLabel?: string;
}) {
  if (!value) return null;
  return (
    <div className="flex items-start justify-between gap-4 py-1.5 border-b border-border last:border-0">
      <span className="text-xs text-muted-foreground shrink-0">{label}</span>
      <span
        className={`text-xs text-right ${uncertain ? "text-warning-text" : "text-foreground"}`}
        aria-label={valueAriaLabel}
      >
        {value}
        {uncertain ? (
          <AlertTriangle className="ml-1 inline h-3 w-3" aria-label="uncertain" />
        ) : null}
      </span>
    </div>
  );
}

export interface GmailCandidateDetailSheetProps {
  candidate: GmailReviewCandidateView;
  accounts: GmailReviewAccountOption[];
  categories: GmailReviewCategoryOption[];
  masked?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAccepted: () => void;
  onRejected: () => void;
  onReconcile?: () => void;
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
  onReconcile,
}: GmailCandidateDetailSheetProps) {
  const isTransfer = candidate.direction === "transfer";
  const isUnknownType = candidate.direction === null;
  const isAcceptable = !isTransfer && !isUnknownType;

  const currency = candidate.currency ?? "INR";
  const symbol = currencySymbol(currency);

  const warningList = candidate.warnings;
  // Stored as { amount, occurredAt, instrument, ... } where "present" = confident, anything else = uncertain.
  const uncertainty = candidate.uncertainty;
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

  const maskedAmountValue = candidate.has_amount
    ? (() => {
        try {
          return `${currencySymbol(currency)}***`;
        } catch {
          return "••••";
        }
      })()
    : "Not detected";

  const rawDefaultAmount =
    candidate.normalized_amount_minor != null
      ? minorUnitsToDisplay(candidate.normalized_amount_minor, currency)
      : "";
  const rawDefaultMerchant = candidate.normalized_merchant
    ? candidate.normalized_merchant.replace(/\w\S*/g, (t: string) => t.charAt(0).toUpperCase() + t.slice(1).toLowerCase())
    : "";

  const resolver = useMemo(
    () => zodResolver(masked ? makeMaskedAcceptSchema() : makeAcceptSchema(currency)),
    [masked, currency],
  );

  const {
    register,
    control,
    handleSubmit,
    setValue,
    formState: { errors },
  } = useForm<AcceptFormValues>({
    resolver,
    defaultValues: {
      accountId: candidate.account_id ?? "",
      categoryId: "",
      amountDisplay: masked ? "" : rawDefaultAmount,
      occurredAt: formatDate(candidate.normalized_date),
      merchant: masked ? "" : rawDefaultMerchant,
      description: "",
    },
  });

  // Sync only the protected fields when Privacy Mode toggles (or refreshed
  // server props change their canonical values). Other edits/defaults are
  // preserved. When masked, never leave real amount/merchant in form state.
  useEffect(() => {
    setValue("amountDisplay", masked ? "" : rawDefaultAmount, { shouldValidate: false });
    setValue("merchant", masked ? "" : rawDefaultMerchant, { shouldValidate: false });
  }, [masked, candidate.id, rawDefaultAmount, rawDefaultMerchant, setValue]);

  const [submitting, setSubmitting] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [failedAction, setFailedAction] = useState<"accept" | "reject" | null>(null);
  const [possibleDuplicateMatch, setPossibleDuplicateMatch] = useState<
    Extract<AcceptGmailCandidateActionResult, { possibleDuplicate: true }>["match"] | null
  >(null);
  const [acknowledgedDuplicate, setAcknowledgedDuplicate] = useState(false);
  const [blockedInfo, setBlockedInfo] = useState<{
    keyId: string;
    conflictingCandidateId: string;
    conflictingTransactionId: string | null;
    recordingSeparation: boolean;
    navigatingToEntry: boolean;
  } | null>(null);
  const [lookupUnavailableWarning, setLookupUnavailableWarning] = useState(false);
  const [acknowledgedLookupUnavailable, setAcknowledgedLookupUnavailable] = useState(false);

  // Reset duplicate warning state when candidate changes or sheet closes.
  // Multiple synchronous setState calls in one effect are intentional: all
  // duplicate-check state is reset atomically when the viewed candidate changes.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    setPossibleDuplicateMatch(null);
    setAcknowledgedDuplicate(false);
    setBlockedInfo(null);
    setLookupUnavailableWarning(false);
    setAcknowledgedLookupUnavailable(false);
  }, [candidate.id, open]);
  /* eslint-enable react-hooks/set-state-in-effect */
  const router = useRouter();
  const inFlightRef = useRef(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const duplicateWarningRef = useRef<HTMLElement>(null);
  const blockedInfoRef = useRef<HTMLElement>(null);
  const lookupUnavailableRef = useRef<HTMLElement>(null);
  const preventFocusRestoreRef = useRef(false);

  // Move focus to the warning section when it appears (WCAG 2.4.3 Focus Order).
  useEffect(() => {
    if (possibleDuplicateMatch) duplicateWarningRef.current?.focus();
  }, [possibleDuplicateMatch]);

  // Move focus to the blocked section when duplicate_blocked first appears.
  useEffect(() => {
    if (blockedInfo) blockedInfoRef.current?.focus();
  }, [blockedInfo]);

  // Move focus to the lookup-unavailable section when STATE D first appears.
  useEffect(() => {
    if (lookupUnavailableWarning) lookupUnavailableRef.current?.focus();
  }, [lookupUnavailableWarning]);

  async function runSubmit() {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setActionError(null);
    let enteredAccept = false;
    try {
      await handleSubmit(async (values) => {
        enteredAccept = true;
        await onAccept(values);
      })();
    } finally {
      if (!enteredAccept) inFlightRef.current = false;
    }
  }

  async function onAccept(values: AcceptFormValues) {
    try {
      let actionInput: Parameters<typeof acceptGmailCandidateAction>[0];
      if (masked) {
        // Masked mode: amount/merchant are never present client-side. The
        // server resolves the detected values from the owned candidate row.
        actionInput = {
          candidateId: candidate.id,
          accountId: values.accountId,
          categoryId: values.categoryId,
          occurredAt: values.occurredAt,
          description: values.description || null,
        };
      } else {
        // makeAcceptSchema's superRefine already validated amountDisplay
        // against this same `currency`, so parsing here cannot fail.
        const { minor } = parseMoneyInput(values.amountDisplay, currency);
        actionInput = {
          candidateId: candidate.id,
          accountId: values.accountId,
          categoryId: values.categoryId,
          amountMinor: minor,
          occurredAt: values.occurredAt,
          merchant: values.merchant || null,
          description: values.description || null,
        };
      }
      setSubmitting(true);
      setActionError(null);
      setFailedAction(null);
      const result = await acceptGmailCandidateAction({
        ...actionInput,
        acknowledgedPossibleDuplicate: acknowledgedDuplicate || undefined,
        acknowledgedLookupUnavailable: acknowledgedLookupUnavailable || undefined,
      });
      if (result.ok) {
        preventFocusRestoreRef.current = true;
        toastConfirmed("Transaction saved from Gmail.");
        onAccepted();
      } else if (result.possibleDuplicate === true) {
        setPossibleDuplicateMatch(result.match);
        return; // finally handles setSubmitting(false) and inFlightRef.current = false
      } else if (result.duplicateBlocked === true) {
        // Identifier enforcement blocked this acceptance. Store context for
        // "Show existing entry" and "It is a different payment". Do not dismiss
        // the sheet — the candidate stays pending in Review.
        setBlockedInfo({
          keyId: result.keyId,
          conflictingCandidateId: result.conflictingCandidateId,
          conflictingTransactionId: result.conflictingTransactionId,
          recordingSeparation: false,
          navigatingToEntry: false,
        });
        // Clear any previous error so only the dedicated blocked section shows.
        setActionError(null);
        setFailedAction(null);
      } else if (result.lookupUnavailable === true) {
        // Duplicate lookup was temporarily unavailable (STATE D). Surface the
        // warning; the user can proceed with "Add anyway" after reviewing manually.
        setLookupUnavailableWarning(true);
        setActionError(null);
        setFailedAction(null);
        return;
      } else {
        const terminal =
          result.result?.status === "not_found" || result.result?.status === "not_acceptable";
        setActionError(result.message ?? "Couldn't save this transaction. Please try again.");
        setFailedAction(terminal ? null : "accept");
        if (terminal) onReconcile?.();
      }
    } catch {
      setActionError("Couldn't confirm whether this transaction was saved. Please try again — retrying won't save it twice.");
      setFailedAction("accept");
      onReconcile?.();
    } finally {
      setSubmitting(false);
      inFlightRef.current = false;
    }
  }

  async function handleReject() {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setActionError(null);
    setFailedAction(null);
    setRejecting(true);
    try {
      const result = await rejectGmailCandidateAction(candidate.id);
      if (result.ok) {
        preventFocusRestoreRef.current = true;
        toastConfirmed("Candidate dismissed.");
        onRejected();
      } else {
        const message = result.message ?? "Couldn't dismiss this item. Please try again.";
        const terminal = /already reviewed|no longer available/i.test(message);
        setActionError(message);
        setFailedAction(terminal ? null : "reject");
        onReconcile?.();
      }
    } catch {
      setActionError("Couldn't dismiss this item. Please try again.");
      setFailedAction("reject");
      onReconcile?.();
    } finally {
      setRejecting(false);
      inFlightRef.current = false;
    }
  }

  async function handleRecordSeparation() {
    if (!blockedInfo || inFlightRef.current) return;
    inFlightRef.current = true;
    setBlockedInfo((prev) => prev ? { ...prev, recordingSeparation: true } : null);
    setActionError(null);
    try {
      const result = await recordIdentifierSeparationAction({
        keyId: blockedInfo.keyId,
        candidateA: candidate.id,
        candidateB: blockedInfo.conflictingCandidateId,
      });
      if (result.ok) {
        setBlockedInfo(null);
        // Separation recorded — the user must now explicitly re-submit acceptance.
        setActionError(null);
        setFailedAction("accept");
      } else {
        setBlockedInfo((prev) => prev ? { ...prev, recordingSeparation: false } : null);
        setActionError(result.message);
      }
    } catch {
      setBlockedInfo((prev) => prev ? { ...prev, recordingSeparation: false } : null);
      setActionError("Couldn't record this. Please try again.");
    } finally {
      inFlightRef.current = false;
    }
  }

  function handleShowExistingEntry() {
    if (!blockedInfo?.conflictingTransactionId) return;
    setBlockedInfo((prev) => prev ? { ...prev, navigatingToEntry: true } : null);
    router.push(
      `/cash-flow/transactions?highlight=${encodeURIComponent(blockedInfo.conflictingTransactionId)}&from=review`,
    );
  }

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void runSubmit();
  }

  function handleRetry() {
    // Keep focus inside the sheet when the inline alert unmounts on retry.
    contentRef.current?.focus();
    if (failedAction === "accept") {
      void runSubmit();
    } else if (failedAction === "reject") {
      void handleReject();
    }
  }

  function handleOpenChange(nextOpen: boolean) {
    if (!nextOpen && (submitting || rejecting || inFlightRef.current)) return;
    if (nextOpen) preventFocusRestoreRef.current = false;
    setActionError(null);
    setFailedAction(null);
    onOpenChange(nextOpen);
  }

  return (
    <Sheet open={open} onOpenChange={handleOpenChange}>
      <SheetContent
        side="right"
        className="w-full max-w-md overflow-y-auto"
        aria-label="Gmail candidate details"
        aria-busy={submitting || rejecting}
        onCloseAutoFocus={(event) => {
          if (preventFocusRestoreRef.current) event.preventDefault();
        }}
      >
        <SheetHeader>
          <SheetTitle>Review detected transaction</SheetTitle>
          <SheetDescription>
            Spenmate detected a possible transaction from a Gmail email. Review the evidence
            and save it as a transaction, or dismiss it.
          </SheetDescription>
        </SheetHeader>

        <div ref={contentRef} tabIndex={-1} className="space-y-5 py-4">
          {masked ? (
            <p className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
              Privacy Mode is on. The amount, merchant, sender, and reference are hidden.
              Detected values are saved unchanged. Turn off Privacy Mode to review or edit
              them.
            </p>
          ) : null}

          {/* Evidence section */}
          <section aria-label="Extracted evidence">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">
              What was detected
            </h3>
            <div className="rounded-md border border-border bg-muted/40 px-3 py-1">
              {masked ? (
                candidate.has_amount ? (
                  <div className="flex items-start justify-between gap-4 py-1.5 border-b border-border last:border-0">
                    <span className="text-xs text-muted-foreground shrink-0">Amount</span>
                    <Money
                      value={DomainMoney.fromMinorUnits(0n, currency)}
                      masked
                      size="body"
                      className="text-xs!"
                    />
                  </div>
                ) : null
              ) : candidate.normalized_amount_minor != null && candidate.currency ? (
                <div className="flex items-start justify-between gap-4 py-1.5 border-b border-border last:border-0">
                  <span className="text-xs text-muted-foreground shrink-0">Amount</span>
                  <span className="text-right">
                    <Money
                      value={DomainMoney.fromMinorUnits(
                        BigInt(candidate.normalized_amount_minor),
                        candidate.currency,
                      )}
                      size="body"
                      className="text-xs!"
                    />
                    {isUncertain("amount") ? (
                      <AlertTriangle
                        className="ml-1 inline h-3 w-3 text-warning-text"
                        aria-label="uncertain"
                      />
                    ) : null}
                  </span>
                </div>
              ) : null}
              <EvidenceRow
                label="Date"
                value={formatGmailReviewDate(candidate.normalized_date)}
                uncertain={isUncertain("occurredAt")}
              />
              <EvidenceRow
                label="Merchant"
                value={masked ? (candidate.has_merchant ? "••••" : null) : candidate.normalized_merchant}
                uncertain={isUncertain("descriptor")}
                valueAriaLabel={masked ? "Merchant hidden — Privacy Mode is on" : undefined}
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
              <EvidenceRow
                label="Source"
                value={masked ? (candidate.has_sender ? "••••" : null) : candidate.sender}
                valueAriaLabel={masked ? "Sender hidden — Privacy Mode is on" : undefined}
              />
              <EvidenceRow
                label="Reference"
                value={
                  masked ? (candidate.has_reference ? "••••" : null) : candidate.reference_id
                }
                valueAriaLabel={masked ? "Reference hidden — Privacy Mode is on" : undefined}
              />
              <EvidenceRow
                label="Confidence"
                value={`${Math.round(candidate.confidence_score * 100)}%`}
              />
            </div>
          </section>

          {/* STATE E: Duplicate blocked (DE08-B-2) — non-dismissible authoritative conflict */}
          {blockedInfo ? (
            <section
              ref={blockedInfoRef}
              tabIndex={-1}
              aria-label="Payment already recorded"
              aria-live="assertive"
            >
              <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3 space-y-2">
                <div className="flex items-center gap-2">
                  <ShieldAlert className="h-4 w-4 text-destructive shrink-0" aria-hidden />
                  <span className="text-sm font-semibold text-foreground">
                    This payment reference is already recorded
                  </span>
                </div>
                <p id="duplicate-blocked-desc" className="text-xs text-muted-foreground">
                  {blockedInfo.conflictingTransactionId
                    ? "A transaction using this payment reference was already saved. If this is the same payment, no further action is needed."
                    : "This payment reference is already in use. If this is a genuinely separate payment, you can record it separately."}
                </p>
              </div>
            </section>
          ) : null}

          {/* STATE D: Lookup unavailable (DE08-B-6) */}
          {lookupUnavailableWarning && !acknowledgedLookupUnavailable ? (
            <section
              ref={lookupUnavailableRef}
              tabIndex={-1}
              aria-label="Duplicate check unavailable"
              role="alert"
            >
              <div className="rounded-md border border-warning/30 bg-warning/5 p-3">
                <div className="flex items-center gap-2 mb-2">
                  <AlertTriangle className="h-4 w-4 text-warning-text shrink-0" aria-hidden />
                  <span className="text-xs font-semibold text-warning-text">
                    Could not check for existing entries
                  </span>
                </div>
                <p id="lookup-unavailable-desc" className="text-xs text-warning-text mb-3">
                  {"We couldn't check whether this payment has already been recorded. You can still add it, but check your recent transactions first."}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="text-xs"
                    aria-describedby="lookup-unavailable-desc"
                    onClick={() => {
                      setAcknowledgedLookupUnavailable(true);
                      setLookupUnavailableWarning(false);
                    }}
                  >
                    Add anyway
                  </Button>
                </div>
              </div>
            </section>
          ) : null}

          {/* Possible-duplicate advisory (DE08-A) */}
          {possibleDuplicateMatch && !acknowledgedDuplicate ? (
            <section
              ref={duplicateWarningRef}
              tabIndex={-1}
              aria-label="Possible duplicate warning"
              role="alert"
            >
              <div className="rounded-md border border-warning/30 bg-warning/5 p-3">
                <div className="flex items-center gap-2 mb-2">
                  <AlertTriangle className="h-4 w-4 text-warning-text shrink-0" aria-hidden />
                  <span className="text-xs font-semibold text-warning-text">
                    {possibleDuplicateMatch.strength === "strong"
                      ? "This payment may already be recorded"
                      : "This payment looks similar to an existing entry"}
                  </span>
                </div>
                <p id="duplicate-warning-desc" className="text-xs text-warning-text mb-3">
                  {possibleDuplicateMatch.strength === "strong"
                    ? "Check the existing entry before adding another."
                    : "Review the details to make sure it isn't already recorded."}
                </p>
                <div className="flex flex-wrap gap-2">
                  {possibleDuplicateMatch.strength === "strong" &&
                    possibleDuplicateMatch.matchingCandidates.some((c) => c.created_transaction_id) ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="text-xs"
                      aria-describedby="duplicate-warning-desc"
                      onClick={() => {
                        const txId = possibleDuplicateMatch.matchingCandidates.find(
                          (c) => c.created_transaction_id,
                        )?.created_transaction_id;
                        if (txId) {
                          router.push(
                            `/cash-flow/transactions?highlight=${encodeURIComponent(txId)}&from=review`,
                          );
                        }
                      }}
                    >
                      Check existing entry
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="text-xs"
                    aria-describedby="duplicate-warning-desc"
                    onClick={() => {
                      setPossibleDuplicateMatch(null);
                      setAcknowledgedDuplicate(true);
                    }}
                  >
                    Add anyway
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="text-xs"
                    aria-describedby="duplicate-warning-desc"
                    onClick={() => setPossibleDuplicateMatch(null)}
                  >
                    Review first
                  </Button>
                </div>
              </div>
            </section>
          ) : null}

          {/* Warnings */}
          {warningList.length > 0 ? (
            <section aria-label="Extraction warnings">
              <div className="rounded-md border border-warning/30 bg-warning/5 p-3">
                <div className="flex items-center gap-2 mb-2">
                  <AlertTriangle className="h-4 w-4 text-warning-text shrink-0" aria-hidden />
                  <span className="text-xs font-semibold text-warning-text">
                    Extraction notes
                  </span>
                </div>
                <ul className="space-y-1 list-disc list-inside">
                  {warningList.map((w) => (
                    <li key={w} className="text-xs text-warning-text">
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
              onSubmit={handleFormSubmit}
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
                    <Select value={field.value} onValueChange={field.onChange} disabled={submitting || rejecting}>
                      <SelectTrigger
                        ref={field.ref}
                        id="cf-review-account"
                        className="w-full"
                        disabled={submitting || rejecting}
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
                    <Select value={field.value} onValueChange={field.onChange} disabled={submitting || rejecting}>
                      <SelectTrigger
                        ref={field.ref}
                        id="cf-review-category"
                        className="w-full"
                        disabled={submitting || rejecting}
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
                {masked ? (
                  <Input
                    key="cf-review-amount-masked"
                    id="cf-review-amount"
                    readOnly
                    disabled={submitting || rejecting}
                    value={maskedAmountValue}
                    aria-label={
                      candidate.has_amount
                        ? "Amount hidden — Privacy Mode is on"
                        : "Amount not detected"
                    }
                  />
                ) : (
                  <Input
                    key="cf-review-amount-editable"
                    id="cf-review-amount"
                    inputMode="decimal"
                    disabled={submitting || rejecting}
                    aria-invalid={!!errors.amountDisplay}
                    aria-describedby={errors.amountDisplay ? errorId("cf-review-amount") : undefined}
                    {...register("amountDisplay")}
                  />
                )}
              </FormField>

              <FormField id="cf-review-date" label="Date" error={errors.occurredAt?.message}>
                <Input
                  id="cf-review-date"
                  type="date"
                  disabled={submitting || rejecting}
                  aria-invalid={!!errors.occurredAt}
                  aria-describedby={errors.occurredAt ? errorId("cf-review-date") : undefined}
                  {...register("occurredAt")}
                />
              </FormField>

              <FormField
                id="cf-review-merchant"
                label={masked ? "Merchant" : "Merchant (optional)"}
                error={masked ? undefined : errors.merchant?.message}
              >
                {masked ? (
                  <Input
                    key="cf-review-merchant-masked"
                    id="cf-review-merchant"
                    readOnly
                    disabled={submitting || rejecting}
                    value={candidate.has_merchant ? "••••" : "Not detected"}
                    aria-label={
                      candidate.has_merchant
                        ? "Merchant hidden — Privacy Mode is on"
                        : "Merchant not detected"
                    }
                  />
                ) : (
                  <Input
                    key="cf-review-merchant-editable"
                    id="cf-review-merchant"
                    disabled={submitting || rejecting}
                    aria-invalid={!!errors.merchant}
                    aria-describedby={errors.merchant ? errorId("cf-review-merchant") : undefined}
                    {...register("merchant")}
                  />
                )}
              </FormField>

              <FormField
                id="cf-review-description"
                label="Description (optional)"
                error={errors.description?.message}
              >
                <Input
                  id="cf-review-description"
                  disabled={submitting || rejecting}
                  aria-invalid={!!errors.description}
                  aria-describedby={errors.description ? errorId("cf-review-description") : undefined}
                  {...register("description")}
                />
              </FormField>

              {masked && !candidate.has_amount ? (
                <p className="text-xs text-muted-foreground">
                  No amount was detected for this item. Turn off Privacy Mode to enter it manually,
                  or dismiss this item.
                </p>
              ) : null}
            </form>
          ) : null}

          {actionError ? (
            <ReviewActionError
              message={actionError}
              onRetry={failedAction ? handleRetry : undefined}
            />
          ) : null}
        </div>

        <SheetFooter className="flex-col gap-2 sm:flex-row">
          {blockedInfo ? (
            <>
              {blockedInfo.conflictingTransactionId ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleShowExistingEntry}
                  disabled={
                    blockedInfo.navigatingToEntry ||
                    blockedInfo.recordingSeparation ||
                    submitting ||
                    rejecting
                  }
                  aria-describedby="duplicate-blocked-desc"
                  className="w-full sm:w-auto"
                >
                  {blockedInfo.navigatingToEntry ? "Opening…" : "Show existing entry"}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="outline"
                onClick={() => void handleRecordSeparation()}
                disabled={
                  blockedInfo.recordingSeparation ||
                  blockedInfo.navigatingToEntry ||
                  submitting ||
                  rejecting
                }
                aria-describedby="duplicate-blocked-desc"
                className="w-full sm:w-auto"
              >
                {blockedInfo.recordingSeparation ? "Recording…" : "It is a different payment"}
              </Button>
            </>
          ) : null}
          {isAcceptable ? (
            <Button
              type="submit"
              form="accept-form"
              disabled={
                submitting ||
                rejecting ||
                !!blockedInfo ||
                (lookupUnavailableWarning && !acknowledgedLookupUnavailable) ||
                (!!actionError && !failedAction) ||
                (masked && !candidate.has_amount)
              }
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
            onClick={() => handleOpenChange(false)}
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
    body_truncated: "This email was too long to read in full, so the amount, date, or other details shown may be missing or incorrect.",
    upi_weak_evidence: "UPI payment inferred from limited evidence.",
    marketing_with_amount: "Email appears promotional; transaction details may not be real.",
  };
  return map[code] ?? code.replace(/_/g, " ");
}
