"use client";

import { useState, useTransition } from "react";
import { Mail, AlertTriangle, CheckCircle2, HelpCircle, ChevronRight } from "lucide-react";
import type { GmailCandidateRow, GmailCandidateDirection } from "@spencare/domain-application";
import type { AccountRow, CategoryRow } from "@spencare/domain-application";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { toastConfirmed, toastError } from "@/lib/toast";
import { formatMinorUnits } from "@/lib/currency-format";
import { rejectGmailCandidateAction } from "./actions";
import { GmailCandidateDetailSheet } from "./gmail-candidate-detail-sheet";

interface GmailReviewListProps {
  candidates: GmailCandidateRow[];
  accounts: AccountRow[];
  categories: CategoryRow[];
  masked?: boolean;
}

function confidenceBand(score: number): { label: string; className: string } {
  if (score >= 0.8) return { label: "High confidence", className: "text-emerald-700 dark:text-emerald-400" };
  if (score >= 0.5) return { label: "Medium confidence", className: "text-amber-700 dark:text-amber-400" };
  return { label: "Low confidence", className: "text-destructive" };
}

function directionLabel(direction: GmailCandidateDirection): { text: string; variant: "default" | "secondary" | "outline" | "destructive" } {
  if (direction === "expense") return { text: "Expense", variant: "destructive" };
  if (direction === "income") return { text: "Income", variant: "default" };
  if (direction === "transfer") return { text: "Transfer", variant: "secondary" };
  return { text: "Unknown type", variant: "outline" };
}

function formatCandidateAmount(candidate: GmailCandidateRow): string | null {
  if (candidate.normalized_amount_minor == null || !candidate.currency) return null;
  try {
    const f = formatMinorUnits(BigInt(candidate.normalized_amount_minor), candidate.currency);
    return `${f.symbol}${f.integerPart}${f.decimalPart ? `.${f.decimalPart}` : ""}`;
  } catch {
    return null;
  }
}

function formatCandidateDate(candidate: GmailCandidateRow): string | null {
  if (!candidate.normalized_date) return null;
  try {
    return new Date(candidate.normalized_date).toLocaleDateString("en-IN", {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  } catch {
    return candidate.normalized_date;
  }
}

function CandidateCard({
  candidate,
  accounts,
  categories,
  masked,
  onRemove,
}: {
  candidate: GmailCandidateRow;
  accounts: AccountRow[];
  categories: CategoryRow[];
  masked?: boolean;
  onRemove: (id: string) => void;
}) {
  const [detailOpen, setDetailOpen] = useState(false);
  const [rejecting, startRejecting] = useTransition();

  const amount = formatCandidateAmount(candidate);
  const date = formatCandidateDate(candidate);
  const { label: confidenceLabel, className: confidenceClass } = confidenceBand(candidate.confidence_score);
  const { text: dirText, variant: dirVariant } = directionLabel(candidate.direction);

  const warnings = extractWarningLabels(candidate);
  const isTransfer = candidate.direction === "transfer";
  const isUnknownType = candidate.direction === null;

  async function handleReject() {
    startRejecting(async () => {
      const result = await rejectGmailCandidateAction(candidate.id);
      if (result.ok) {
        toastConfirmed("Candidate dismissed.");
        onRemove(candidate.id);
      } else {
        toastError(result.message ?? "Could not dismiss candidate.");
      }
    });
  }

  return (
    <>
      <div className="rounded-lg border border-border bg-card p-4 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <Mail className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="font-medium text-sm truncate">
              {candidate.normalized_merchant
                ? toTitleCase(candidate.normalized_merchant)
                : candidate.sender
                  ? `From ${candidate.sender}`
                  : "Unknown sender"}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {masked ? (
              <span className="font-semibold tabular-nums text-sm text-muted-foreground" aria-label="Amount hidden">••••</span>
            ) : amount ? (
              <span className="font-semibold tabular-nums text-sm">{amount}</span>
            ) : (
              <span className="text-muted-foreground text-sm">Amount unknown</span>
            )}
            <Badge variant={dirVariant} className="text-xs">
              {dirText}
            </Badge>
          </div>
        </div>

        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {date ? <span>{date}</span> : <span>Date unknown</span>}
          {candidate.sender ? <span>{candidate.sender}</span> : null}
          <span className={confidenceClass}>{confidenceLabel}</span>
          {candidate.account_match_required && (
            <span className="flex items-center gap-1 text-amber-700 dark:text-amber-400">
              <AlertTriangle className="h-3 w-3" aria-hidden />
              Account required
            </span>
          )}
        </div>

        {warnings.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {warnings.map((w) => (
              <span
                key={w}
                className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300"
              >
                <HelpCircle className="h-2.5 w-2.5" aria-hidden />
                {w}
              </span>
            ))}
          </div>
        ) : null}

        {isTransfer || isUnknownType ? (
          <p className="text-xs text-muted-foreground">
            {isTransfer
              ? "This looks like a transfer or repayment. Add it manually using the transaction form."
              : "The transaction type could not be determined. Review the evidence below before deciding."}
          </p>
        ) : null}

        <div className="flex items-center gap-2 pt-1">
          <Button
            variant="outline"
            size="sm"
            className="flex items-center gap-1"
            onClick={() => setDetailOpen(true)}
            aria-label={`Review details for ${candidate.normalized_merchant ?? "this candidate"}`}
          >
            Review
            <ChevronRight className="h-3.5 w-3.5" aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={handleReject}
            disabled={rejecting}
            aria-label={`Dismiss ${candidate.normalized_merchant ?? "this candidate"}`}
            className="text-muted-foreground hover:text-destructive"
          >
            {rejecting ? "Dismissing…" : "Dismiss"}
          </Button>
        </div>
      </div>

      <GmailCandidateDetailSheet
        candidate={candidate}
        accounts={accounts}
        categories={categories}
        masked={masked}
        open={detailOpen}
        onOpenChange={setDetailOpen}
        onAccepted={() => {
          setDetailOpen(false);
          onRemove(candidate.id);
        }}
        onRejected={() => {
          setDetailOpen(false);
          onRemove(candidate.id);
        }}
      />
    </>
  );
}

function extractWarningLabels(candidate: GmailCandidateRow): string[] {
  const labels: string[] = [];
  const w = candidate.extraction_warnings as Record<string, unknown> | null;
  if (!w) return labels;
  const warnings = Array.isArray(w.warnings) ? (w.warnings as string[]) : [];
  for (const warn of warnings) {
    if (warn === "direction_conflict") labels.push("Conflicting direction signals");
    else if (warn === "ambiguous_event_unresolved") labels.push("Ambiguous event");
    else if (warn === "amount_conflict") labels.push("Conflicting amounts");
  }
  if (candidate.account_match_required) {
    // surfaced in the card body already
  }
  return labels;
}

function toTitleCase(str: string): string {
  return str.replace(/\w\S*/g, (txt) => txt.charAt(0).toUpperCase() + txt.slice(1).toLowerCase());
}

export function GmailReviewList({ candidates, accounts, categories, masked }: GmailReviewListProps) {
  const [visible, setVisible] = useState<GmailCandidateRow[]>(candidates);

  function remove(id: string) {
    setVisible((prev) => prev.filter((c) => c.id !== id));
  }

  if (visible.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3 py-16 text-center text-muted-foreground">
        <CheckCircle2 className="h-10 w-10 text-emerald-500" aria-hidden />
        <p className="font-medium">All caught up</p>
        <p className="text-sm max-w-xs">
          No pending transactions to review from Gmail right now.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        {visible.length} pending {visible.length === 1 ? "transaction" : "transactions"} detected from Gmail.
        Review each one before saving.
      </p>
      {visible.map((candidate) => (
        <CandidateCard
          key={candidate.id}
          candidate={candidate}
          accounts={accounts}
          categories={categories}
          masked={masked}
          onRemove={remove}
        />
      ))}
    </div>
  );
}
