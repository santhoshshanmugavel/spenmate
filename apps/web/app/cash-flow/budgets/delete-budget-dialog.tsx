"use client";

import { useRef, useState } from "react";
import type { BudgetWithUsage } from "@spencare/domain-application";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import {
  ConsequentialActionPreview,
  type ActionPreview,
  type ConsequentialActionState,
} from "@/components/spencare/consequential-action-preview";
import { formatMinorUnits } from "@/lib/currency-format";
import { toastConfirmed, toastError } from "@/lib/toast";
import { deleteBudgetAction, deleteBudgetAndUpcomingAction, createBudgetAction } from "./actions";

const CURRENCY = "INR";

function formatMonthLabel(periodStart: string): string {
  return new Date(periodStart + "T00:00:00Z").toLocaleDateString("en-IN", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

type DeleteScope = "this_month" | "this_month_and_upcoming";

/**
 * Step 1: scope picker -- asks whether to delete just this month or this
 * month + all upcoming months. Step 2: standard ConsequentialActionPreview.
 * Historical months are never touched by either scope.
 */
export function DeleteBudgetDialog({
  budget,
  categoryName,
  open,
  onOpenChange,
  onDeleted,
}: {
  budget: BudgetWithUsage;
  categoryName: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted: () => void;
}) {
  const [scope, setScope] = useState<DeleteScope | null>(null);
  const [state, setState] = useState<ConsequentialActionState>("proposed");
  const [errorMessage, setErrorMessage] = useState<string | undefined>();
  const contentRef = useRef<HTMLDivElement>(null);

  const limitField = formatMinorUnits(BigInt(budget.limitMinor), CURRENCY);
  const monthLabel = formatMonthLabel(budget.periodStart);

  const preview: ActionPreview = {
    commandType: scope === "this_month_and_upcoming" ? "deleteBudgetAndUpcoming" : "deleteBudget",
    summary:
      scope === "this_month_and_upcoming"
        ? `Delete the ${categoryName} budget for ${monthLabel} and all upcoming months? Past months are not affected.`
        : `Delete the ${categoryName} budget for ${monthLabel} only?`,
    fields: [
      { label: "Category", value: categoryName },
      { label: "Monthly limit", value: `${limitField.symbol}${limitField.integerPart}.${limitField.decimalPart}`, emphasis: true },
      ...(scope === "this_month_and_upcoming"
        ? [{ label: "Scope", value: `${monthLabel} and all upcoming months` }]
        : [{ label: "Scope", value: `${monthLabel} only` }]),
    ],
    undoable: scope === "this_month",
  };

  async function handleConfirm() {
    setState("confirming");
    const result =
      scope === "this_month_and_upcoming"
        ? await deleteBudgetAndUpcomingAction(budget.id)
        : await deleteBudgetAction(budget.id);
    if (!result.ok) {
      setErrorMessage(result.error.message);
      setState("error");
      toastError(result.error.message);
      return;
    }
    setState("confirmed");
    const label = scope === "this_month_and_upcoming"
      ? `${categoryName} budget deleted for ${monthLabel} and upcoming months.`
      : `${categoryName} budget deleted.`;
    toastConfirmed(label, scope === "this_month" ? { undoable: true, onUndo: handleUndo } : undefined);
    setTimeout(() => {
      onDeleted();
    }, 1200);
  }

  async function handleUndo() {
    await createBudgetAction({
      categoryId: budget.categoryId,
      amountMinor: budget.limitMinor,
      periodStart: budget.periodStart,
    });
    toastConfirmed("Budget restored.");
    onDeleted();
  }

  function handleCancel() {
    setState("cancelled");
    setTimeout(() => onOpenChange(false), 500);
  }

  function handleRetry() {
    setErrorMessage(undefined);
    setState("proposed");
  }

  function handleClose() {
    // Reset scope so the next open starts at the picker again.
    setTimeout(() => setScope(null), 300);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && state !== "confirmed") handleCancel();
        else onOpenChange(next);
        if (!next) handleClose();
      }}
    >
      <DialogContent
        ref={contentRef}
        className="sm:max-w-md"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          const first = contentRef.current?.querySelector<HTMLButtonElement>("button");
          first?.focus();
        }}
        showCloseButton={false}
      >
        <DialogTitle className="sr-only">Delete budget</DialogTitle>

        {scope === null ? (
          <div className="space-y-4 py-2">
            <p className="text-sm font-medium text-foreground">
              Delete the <strong>{categoryName}</strong> budget for {monthLabel}?
            </p>
            <p className="text-xs text-muted-foreground">Choose how far this deletion applies.</p>
            <div className="flex flex-col gap-2">
              <Button
                variant="outline"
                className="w-full justify-start text-left"
                onClick={() => setScope("this_month")}
              >
                Only {monthLabel}
              </Button>
              <Button
                variant="outline"
                className="w-full justify-start text-left"
                onClick={() => setScope("this_month_and_upcoming")}
              >
                {monthLabel} and all upcoming months
              </Button>
            </div>
            <Button variant="ghost" size="sm" className="w-full" onClick={handleCancel}>
              Cancel
            </Button>
          </div>
        ) : (
          <ConsequentialActionPreview
            preview={preview}
            state={state}
            errorMessage={errorMessage}
            onConfirm={handleConfirm}
            onCancel={() => setScope(null)}
            onRetry={handleRetry}
            onUndo={scope === "this_month" ? handleUndo : undefined}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
