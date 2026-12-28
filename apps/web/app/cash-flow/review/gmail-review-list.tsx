"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Mail, AlertTriangle, CheckCircle2, HelpCircle, ChevronRight } from "lucide-react";
import { Money as DomainMoney } from "@spencare/domain-core";
import type { GmailCandidateDirection } from "@spencare/domain-application";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Money } from "@/components/spencare/money";
import { toastConfirmed } from "@/lib/toast";
import { rejectGmailCandidateAction } from "./actions";
import { GmailCandidateDetailSheet } from "./gmail-candidate-detail-sheet";
import { ReviewActionError } from "./review-action-error";
import {
  formatGmailReviewDate,
  type GmailReviewAccountOption,
  type GmailReviewCandidateView,
  type GmailReviewCategoryOption,
} from "./gmail-review-view";

interface GmailReviewListProps {
  candidates: GmailReviewCandidateView[];
  accounts: GmailReviewAccountOption[];
  categories: GmailReviewCategoryOption[];
  masked?: boolean;
}

function confidenceBand(score: number): { label: string; className: string } {
  if (score >= 0.8) return { label: "High confidence", className: "text-success" };
  if (score >= 0.5) return { label: "Medium confidence", className: "text-warning-text" };
  return { label: "Low confidence", className: "text-destructive" };
}

// Pairing text-{x} with its own bg-{x}-subtle tint measurably reduces contrast
// (same-hue text-on-tint loses more margin than text-on-neutral) — two
// combinations dropped below the 4.5:1 AA text minimum. Matching the
// existing border+text-only precedent (ai-provider-manager.tsx's
// `variant="outline" className="border-success text-success"`) keeps the
// badge on its neutral card background, where all three verified pass AA
// in both themes (4.66-6.35:1).
const DIRECTION_BADGE_CLASSES: Record<"expense" | "income" | "transfer", string> = {
  expense: "border-expense/30 text-expense",
  income: "border-income/30 text-income",
  transfer: "border-transfer/30 text-transfer",
};

function directionLabel(direction: GmailCandidateDirection): { text: string; className: string } {
  if (direction === "expense") return { text: "Expense", className: DIRECTION_BADGE_CLASSES.expense };
  if (direction === "income") return { text: "Income", className: DIRECTION_BADGE_CLASSES.income };
  if (direction === "transfer") return { text: "Transfer", className: DIRECTION_BADGE_CLASSES.transfer };
  return { text: "Unknown type", className: "" };
}

function CandidateCard({
  candidate,
  accounts,
  categories,
  masked,
  onRemove,
  onReconcile,
}: {
  candidate: GmailReviewCandidateView;
  accounts: GmailReviewAccountOption[];
  categories: GmailReviewCategoryOption[];
  masked?: boolean;
  onRemove: (id: string) => void;
  onReconcile: () => void;
}) {
  const [detailOpen, setDetailOpen] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionRetryable, setActionRetryable] = useState(true);
  const inFlightRef = useRef(false);
  const cardRef = useRef<HTMLDivElement>(null);

  const date = formatGmailReviewDate(candidate.normalized_date);
  const title = masked
    ? candidate.has_merchant
      ? "Merchant hidden"
      : candidate.has_sender
        ? "Sender hidden"
        : "Unknown sender"
    : candidate.normalized_merchant
      ? toTitleCase(candidate.normalized_merchant)
      : candidate.sender
        ? `From ${candidate.sender}`
        : "Unknown sender";
  const showSenderLine = masked
    ? candidate.has_merchant && candidate.has_sender
    : !!candidate.sender;
  const reviewLabel = masked
    ? "Review details for this transaction"
    : `Review details for ${candidate.normalized_merchant ?? "this candidate"}`;
  const dismissLabel = rejecting
    ? "Dismissing item"
    : masked
      ? "Dismiss this transaction"
      : `Dismiss ${candidate.normalized_merchant ?? "this candidate"}`;
  const { label: confidenceLabel, className: confidenceClass } = confidenceBand(candidate.confidence_score);
  const { text: dirText, className: dirClassName } = directionLabel(candidate.direction);

  const warnings = extractWarningLabels(candidate);
  const isTransfer = candidate.direction === "transfer";
  const isUnknownType = candidate.direction === null;

  async function handleReject() {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setActionError(null);
    setActionRetryable(true);
    setRejecting(true);
    try {
      const result = await rejectGmailCandidateAction(candidate.id);
      if (result.ok) {
        toastConfirmed("Candidate dismissed.");
        onRemove(candidate.id);
      } else {
        const message = result.message ?? "Couldn't dismiss this item. Please try again.";
        const terminal = /already reviewed|no longer available/i.test(message);
        setActionError(message);
        setActionRetryable(!terminal);
        if (terminal) onReconcile();
      }
    } catch {
      setActionError("Couldn't dismiss this item. Please try again.");
      setActionRetryable(true);
    } finally {
      setRejecting(false);
      inFlightRef.current = false;
    }
  }

  return (
    <>
      <div ref={cardRef} tabIndex={-1} className="rounded-lg border border-border bg-card p-4 space-y-3" aria-busy={rejecting}>
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <Mail className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="font-medium text-sm truncate">{title}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {masked ? (
              <Money
                value={DomainMoney.fromMinorUnits(0n, candidate.currency ?? "INR")}
                masked
                size="body"
                className="font-semibold"
              />
            ) : candidate.normalized_amount_minor != null && candidate.currency ? (
              <Money
                value={DomainMoney.fromMinorUnits(BigInt(candidate.normalized_amount_minor), candidate.currency)}
                size="body"
                className="font-semibold"
              />
            ) : (
              <span className="text-muted-foreground text-sm">Amount unknown</span>
            )}
            <Badge variant="outline" className={`text-xs ${dirClassName}`}>
              {dirText}
            </Badge>
          </div>
        </div>

        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {date ? <span>{date}</span> : <span>Date unknown</span>}
          {masked ? (
            showSenderLine ? (
              <span aria-label="Sender hidden — Privacy Mode is on">Sender hidden</span>
            ) : null
          ) : candidate.sender ? (
            <span>{candidate.sender}</span>
          ) : null}
          <span className={confidenceClass}>{confidenceLabel}</span>
          {candidate.account_match_required && (
            <span className="flex items-center gap-1 text-warning-text">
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
                className="inline-flex items-center gap-1 rounded-full border border-warning/30 bg-warning/5 px-2 py-0.5 text-[11px] text-warning-text"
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
            id={`review-candidate-${candidate.id}`}
            onClick={() => setDetailOpen(true)}
            disabled={rejecting}
            aria-label={reviewLabel}
          >
            Review
            <ChevronRight className="h-3.5 w-3.5" aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={handleReject}
            disabled={rejecting}
            aria-label={dismissLabel}
            className="text-muted-foreground hover:text-destructive"
          >
            {rejecting ? "Dismissing…" : "Dismiss"}
          </Button>
        </div>

        {actionError ? (
          <ReviewActionError
            message={actionError}
            onRetry={
              actionRetryable
                ? () => {
                    cardRef.current?.focus();
                    void handleReject();
                  }
                : undefined
            }
          />
        ) : null}
      </div>

      <GmailCandidateDetailSheet
        candidate={candidate}
        accounts={accounts}
        categories={categories}
        masked={masked}
        open={detailOpen}
        onOpenChange={setDetailOpen}
        onReconcile={onReconcile}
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

function extractWarningLabels(candidate: GmailReviewCandidateView): string[] {
  const labels: string[] = [];
  for (const warn of candidate.warnings) {
    if (warn === "direction_conflict") labels.push("Conflicting direction signals");
    else if (warn === "ambiguous_event_unresolved") labels.push("Ambiguous event");
    else if (warn === "amount_conflict") labels.push("Conflicting amounts");
    else if (warn === "body_truncated") labels.push("Email truncated");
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
  const router = useRouter();
  const [removedIds, setRemovedIds] = useState<Set<string>>(() => new Set());
  const visible = useMemo(
    () => candidates.filter((candidate) => !removedIds.has(candidate.id)),
    [candidates, removedIds],
  );
  const emptyHeadingRef = useRef<HTMLParagraphElement>(null);
  const pendingFocusRef = useRef<string | "empty" | null>(null);

  // Props are the server source of truth. The list derives from props minus
  // only this session's successful removals, so revalidation/prop changes
  // always reconcile without overwriting a just-removed row.
  useEffect(() => {
    const target = pendingFocusRef.current;
    if (!target) return;
    pendingFocusRef.current = null;
    if (target === "empty") {
      emptyHeadingRef.current?.focus();
    } else {
      document.getElementById(`review-candidate-${target}`)?.focus();
    }
  }, [visible]);

  function reconcile() {
    router.refresh();
  }

  function remove(id: string) {
    const index = visible.findIndex((candidate) => candidate.id === id);
    const next = index >= 0 ? (visible[index + 1] ?? visible[index - 1]) : undefined;
    pendingFocusRef.current = next ? next.id : "empty";
    setRemovedIds((prev) => {
      if (prev.has(id)) return prev;
      const nextRemoved = new Set(prev);
      nextRemoved.add(id);
      return nextRemoved;
    });
    router.refresh();
  }

  if (visible.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3 py-16 text-center text-muted-foreground">
        <CheckCircle2 className="h-10 w-10 text-success" aria-hidden />
        <p ref={emptyHeadingRef} tabIndex={-1} className="font-medium">
          All caught up
        </p>
        <p className="text-sm max-w-xs">
          No pending transactions to review from Gmail right now.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {masked ? (
        <p className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          Privacy Mode is on. Amounts, merchants, and senders are hidden. Detected values are
          saved unchanged.
        </p>
      ) : null}
      <p className="text-sm text-muted-foreground" aria-live="polite" aria-atomic="true">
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
          onReconcile={reconcile}
        />
      ))}
    </div>
  );
}
