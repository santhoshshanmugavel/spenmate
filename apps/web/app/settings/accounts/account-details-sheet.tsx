"use client";

import { useState } from "react";
import {
  calculateCreditCardBillCycle,
  billingConfigFromAccount,
  derivePreparationStatus,
  Money as DomainMoney,
  type CreditCardPaymentStatus,
} from "@spencare/domain-core";
import type { AccountRow, CreditLimitGroupSummary } from "@spencare/domain-application";
import type { CardReserveDetail } from "@spencare/domain-infra";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Money } from "@/components/spencare/money";
import { Separator } from "@/components/ui/separator";
import { Landmark, Banknote, CreditCard, CircleCheck, ChevronDown, ChevronRight, Briefcase, History, RefreshCw } from "lucide-react";
import type { CreditCardObligation, StatementTransaction } from "@spencare/domain-application";
import { EpfoAccountDetailsBody } from "./epfo-account-details-body";
import { CreditCardPaymentDialog } from "@/app/cash-flow/upcoming/credit-card-actions";

const CURRENCY = "INR";

function todayIsoLocal(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const PAYMENT_STATUS_LABELS: Record<CreditCardPaymentStatus, string> = {
  statement_closed: "Billed",
  due_soon: "Due soon",
  due_today: "Due today",
  overdue: "Overdue",
  paid: "Paid",
};

function dueDateHint(daysUntilDue: number): string {
  if (daysUntilDue === 0) return "Due today";
  if (daysUntilDue === 1) return "Due tomorrow";
  if (daysUntilDue > 0) return `Due in ${daysUntilDue} days`;
  if (daysUntilDue === -1) return "Overdue by 1 day";
  return `Overdue by ${Math.abs(daysUntilDue)} days`;
}

function formatDate(iso: string): string {
  const parts = iso.split("-").map(Number);
  const d = new Date(parts[0]!, parts[1]! - 1, parts[2]!);
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

function Row({ label, children, highlighted }: { label: string; children: React.ReactNode; highlighted?: boolean }) {
  return (
    <div className={["flex items-center justify-between py-2.5", highlighted ? "text-foreground font-medium" : ""].join(" ")}>
      <span className={highlighted ? "text-sm font-medium" : "text-sm text-muted-foreground"}>{label}</span>
      <span className={highlighted ? "text-sm font-semibold tabular-nums" : "text-sm tabular-nums"}>{children}</span>
    </div>
  );
}

function SectionHeading({ children }: { children: React.ReactNode }) {
  return <p className="mt-4 mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{children}</p>;
}

/** Plain, server-fetched billing status for the credit card currently being viewed (null while unknown/loading, or when billing days aren't configured). The paid/remaining fields are optional only because older server routes did not populate them; the current page.tsx fills them. */
export interface CreditCardBillingStatusView {
  statementBalanceMinor: number;
  paymentStatus: CreditCardPaymentStatus;
  obligationStatus: "unpaid" | "partial" | "paid";
  /** Bill due date (= most recently closed cycle's dueDate). Null when the card is new/no closed cycle yet. */
  dueDate?: string | null;
  /** Minor units already paid against this bill. */
  paidMinor?: number;
  /** Minor units still owed on this bill (0 when paid). */
  remainingMinor?: number;
  /** Due date of the next billing cycle, shown as "Next due 5 Nov" after payment. */
  nextBillDueDate?: string | null;
  /** Running balance of the currently-open billing cycle (0 = nothing spent yet). */
  openCycleBalanceMinor?: number;
}

/** One goal contributing to the account's goal reservation. */
export interface GoalReserveItem {
  id: string;
  name: string;
  reservedMinor: number;
  targetMinor: number;
  targetDate: string | null;
}

/** One commitment contributing to the account's commitment reservation. */
export interface CommitmentReserveItem {
  id: string;
  name: string;
  categoryName: string | null;
  frequency: string;
  /** Sum of reserved_minor across every upcoming occurrence of this commitment on this account. Matches the account aggregate exactly. */
  reservedMinor: number;
  /** The nearest upcoming occurrence's expected payment amount in minor units. */
  nextPaymentAmountMinor: number;
  /** The nearest upcoming occurrence's due date (YYYY-MM-DD). */
  nextPaymentDate: string;
  /** Minor units already protected toward the next occurrence (for the preparation-status badge). */
  nextOccurrenceReservedMinor: number;
}

/** Per-account itemized breakdown behind the aggregate reserve rows. Totals of each array exactly reconcile to the aggregate on the same props. */
export interface AccountReserveBreakdown {
  goals: GoalReserveItem[];
  commitments: CommitmentReserveItem[];
}

interface AccountDetailsSheetProps {
  account: AccountRow | null;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  masked: boolean;
  goalReserveMinor: number;
  commitmentReserveMinor: number;
  cardReserveMinor: number;
  cardReserveDetails: CardReserveDetail[];
  billingStatus?: CreditCardBillingStatusView | null;
  /** All of this user's accounts -- used to pick the bank/cash source when
   *  opening Pay Bill from the credit-card details view. Optional for
   *  callers that render a non-CC account; the Pay Bill CTA simply hides
   *  when the list isn't supplied. */
  allAccounts?: AccountRow[];
  /** Fired after a successful Pay Bill so the host page can revalidate.
   *  Optional; defaults to a no-op (the dialog already shows the toast). */
  onBillPaid?: () => void;
  /** Per-item breakdown behind the goals/commitments/loans aggregate rows.
   *  Each category's items sum EXACTLY to the matching aggregate on this
   *  same props object -- see page.tsx for the derivation. Omit when the
   *  caller only wants aggregate rows (older call sites). */
  reserveBreakdown?: AccountReserveBreakdown;
  /** Shared credit limit group this card belongs to (if any). When present,
   *  a "Shared credit limit" section is shown with group-level usage. */
  limitGroupSummary?: CreditLimitGroupSummary | null;
  /** Past obligation rows for this card, newest first. When supplied, a
   *  statement history section is shown. Only passed for credit card accounts. */
  statementHistory?: CreditCardObligation[];
  /** Called when the user clicks "Generate statement" -- the action itself
   *  runs server-side; the host page should call server revalidation after. */
  onGenerateStatement?: () => Promise<unknown>;
  /** Lazily loads the line items for a statement when the user expands it. */
  onLoadStatementLines?: (obligationId: string) => Promise<StatementTransaction[]>;
}

export function AccountDetailsSheet({
  account,
  open,
  onOpenChange,
  masked,
  goalReserveMinor,
  commitmentReserveMinor,
  cardReserveMinor,
  cardReserveDetails,
  billingStatus = null,
  allAccounts = [],
  onBillPaid,
  reserveBreakdown,
  limitGroupSummary = null,
  statementHistory,
  onGenerateStatement,
  onLoadStatementLines,
}: AccountDetailsSheetProps) {
  const [payBillOpen, setPayBillOpen] = useState(false);
  const [generatingStatement, setGeneratingStatement] = useState(false);
  // Section expansion state. Each key corresponds to one reserve
  // category; the row stays collapsed until the user clicks the chevron.
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const toggle = (key: string) => setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));
  if (!account) return null;

  const money = (minor: number, currency = CURRENCY) =>
    DomainMoney.fromMinorUnits(BigInt(minor), currency);

  const isBank = account.type === "bank" || account.type === "cash";
  const isCC = account.type === "credit_card";
  const isEpfo = account.type === "epfo";

  const Icon =
    account.type === "credit_card"
      ? CreditCard
      : account.type === "cash"
        ? Banknote
        : account.type === "epfo"
          ? Briefcase
          : Landmark;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        className={[
          "max-h-[90vh] overflow-y-auto rounded-t-2xl",
          // Tight horizontal padding on phones so narrow screens keep as
          // much content width as possible; relaxes on tablet+. Bottom
          // honors the home-indicator safe-area inset.
          "px-4 sm:px-6",
          "pb-[calc(2rem+env(safe-area-inset-bottom))]",
        ].join(" ")}
      >
        <SheetHeader className="mb-2">
          <div className="flex items-center gap-3 pt-2">
            <Icon className="size-5 text-muted-foreground" />
            <SheetTitle className="text-lg font-semibold">{account.name}</SheetTitle>
          </div>
        </SheetHeader>

        {isBank && (() => {
          const todayIso = todayIsoLocal();
          const goals = reserveBreakdown?.goals ?? [];
          const commitments = reserveBreakdown?.commitments ?? [];

          return (
          <>
            <SectionHeading>Balance</SectionHeading>
            <div className="divide-y divide-border rounded-xl border bg-card px-4">
              <Row label="Current balance" highlighted>
                <Money value={money(account.balance_minor)} masked={masked} size="numeric" />
              </Row>

              <ReserveSection
                label="Reserved for goals"
                countLabel={goals.length > 0 ? `${goals.length} ${goals.length === 1 ? "goal" : "goals"}` : null}
                description="Money protected for things you're saving toward."
                aggregateMinor={goalReserveMinor}
                hasBreakdown={goals.length > 0}
                expanded={!!expanded.goals}
                onToggle={() => toggle("goals")}
                masked={masked}
                money={money}
              >
                {goals.map((g) => (
                  <GoalBreakdownRow key={g.id} item={g} masked={masked} money={money} />
                ))}
              </ReserveSection>

              <ReserveSection
                label="Reserved for commitments"
                countLabel={
                  commitments.length > 0
                    ? `${commitments.length} ${commitments.length === 1 ? "commitment" : "commitments"}`
                    : null
                }
                description="Money protected for payments you expect to make."
                aggregateMinor={commitmentReserveMinor}
                hasBreakdown={commitments.length > 0}
                expanded={!!expanded.commitments}
                onToggle={() => toggle("commitments")}
                masked={masked}
                money={money}
              >
                {commitments.map((c) => (
                  <CommitmentBreakdownRow
                    key={c.id}
                    item={c}
                    todayIso={todayIso}
                    masked={masked}
                    money={money}
                  />
                ))}
              </ReserveSection>

              <ReserveSection
                label="Reserved for card bills"
                countLabel={
                  cardReserveDetails.length > 0
                    ? `${cardReserveDetails.length} ${cardReserveDetails.length === 1 ? "card" : "cards"}`
                    : null
                }
                description="Money protected for upcoming card bills."
                aggregateMinor={cardReserveMinor}
                hasBreakdown={cardReserveDetails.length > 0}
                expanded={!!expanded.cards}
                onToggle={() => toggle("cards")}
                masked={masked}
                money={money}
              >
                {cardReserveDetails.map((d) => (
                  <CardBreakdownRow key={d.creditCardAccountId} detail={d} masked={masked} money={money} />
                ))}
              </ReserveSection>

              <Separator />
              <Row label="Available" highlighted>
                <Money
                  value={money(
                    Math.max(
                      0,
                      account.balance_minor - goalReserveMinor - commitmentReserveMinor - cardReserveMinor,
                    ),
                  )}
                  masked={masked}
                  size="numeric"
                  className="text-success"
                />
              </Row>
            </div>
            <p className="mt-2 px-1 text-xs text-muted-foreground">
              Available is your current balance after protecting money already assigned to goals, commitments, and
              card bills. You move the money yourself unless a specific automatic action says otherwise.
            </p>
          </>
          );
        })()}

        {isCC && (() => {
          const outstanding = account.credit_used_minor ?? 0;
          const limit = account.credit_limit_minor ?? 0;
          const available = Math.max(0, limit - outstanding);
          // Single-date billing model: payment_due_day IS the card's bill
          // due day. statement_close_day is deprecated and ignored here.
          const billConfig = billingConfigFromAccount(account);
          const snapshot = billConfig ? calculateCreditCardBillCycle(todayIsoLocal(), billConfig) : null;
          // The "bill now owed" = the cycle that most recently closed. Its
          // amount is the obligation's statement balance (if we have one),
          // minus whatever the user has already paid against it.
          // Use the obligation row's authoritative paid/remaining, not a
          // re-derivation from credit_used_minor (which includes open-cycle
          // spending and gives wrong answers once the user starts the next cycle).
          const paidMinor = billingStatus?.paidMinor ?? 0;
          const remainingMinor = billingStatus?.remainingMinor ?? outstanding;
          const bankSources = allAccounts.filter((a) => a.type === "bank" || a.type === "cash");
          const canPayBill = bankSources.length > 0 && remainingMinor > 0;

          return (
            <>
              <SectionHeading>Credit Card</SectionHeading>
              <div className="divide-y divide-border rounded-xl border bg-card px-4">
                <Row label="Current outstanding" highlighted>
                  <Money value={money(outstanding, account.currency)} masked={masked} size="numeric" />
                </Row>
                <Row label="Credit limit">
                  {limit > 0 ? (
                    <Money value={money(limit, account.currency)} masked={masked} size="numeric" className="text-muted-foreground" />
                  ) : (
                    <span className="text-muted-foreground">Not set</span>
                  )}
                </Row>
                <Row label="Available credit">
                  {limit > 0 ? (
                    <Money value={money(available, account.currency)} masked={masked} size="numeric" className="text-success" />
                  ) : (
                    <span className="text-muted-foreground">Set credit limit to see this</span>
                  )}
                </Row>
              </div>

              {limitGroupSummary && (
                <>
                  <SectionHeading>Shared Credit Limit</SectionHeading>
                  <div className="divide-y divide-border rounded-xl border bg-card px-4">
                    <Row label="Group">
                      <span className="text-muted-foreground">{limitGroupSummary.name}</span>
                    </Row>
                    <Row label="Group limit">
                      <Money value={money(limitGroupSummary.limit_minor, account.currency)} masked={masked} size="numeric" className="text-muted-foreground" />
                    </Row>
                    <Row label="Total used (all cards)" highlighted>
                      <Money value={money(limitGroupSummary.totalUsedMinor, account.currency)} masked={masked} size="numeric" />
                    </Row>
                    <Row label="Available (group)">
                      <Money value={money(Math.max(0, limitGroupSummary.availableCreditMinor), account.currency)} masked={masked} size="numeric" className="text-success" />
                    </Row>
                    {limitGroupSummary.cards.length > 1 && (
                      <Row label="Cards in group">
                        <span className="text-muted-foreground text-sm">
                          {limitGroupSummary.cards.map((c) => c.name).join(", ")}
                        </span>
                      </Row>
                    )}
                  </div>
                </>
              )}

              {snapshot && (
                <>
                  <SectionHeading>Bill</SectionHeading>
                  <div className="divide-y divide-border rounded-xl border bg-card px-4">
                    <Row label="Bill due">
                      <span className="text-muted-foreground">
                        {billConfig!.billDueDay === 32
                          ? "Last day of month"
                          : `${billConfig!.billDueDay}th of month`}
                      </span>
                    </Row>
                    <Row label="Next bill due" highlighted>
                      <span>{formatDate(snapshot.openCycle.cycleEnd)}</span>
                    </Row>
                    {billingStatus ? (
                      <>
                        <Row label="Bill amount">
                          <Money
                            value={money(billingStatus.statementBalanceMinor, account.currency)}
                            masked={masked}
                            size="numeric"
                            className="text-muted-foreground"
                          />
                        </Row>
                        <Row label="Paid">
                          <Money
                            value={money(paidMinor, account.currency)}
                            masked={masked}
                            size="numeric"
                            className="text-muted-foreground"
                          />
                        </Row>
                        <Row label="Remaining" highlighted>
                          <Money value={money(remainingMinor, account.currency)} masked={masked} size="numeric" />
                        </Row>
                        <Row label="Status" highlighted>
                          <span>{PAYMENT_STATUS_LABELS[billingStatus.paymentStatus]}</span>
                        </Row>
                        {(billingStatus.openCycleBalanceMinor ?? 0) > 0 && (
                          <Row label="Unbilled spending">
                            <span className="flex items-center gap-1">
                              <Money
                                value={money(billingStatus.openCycleBalanceMinor!, account.currency)}
                                masked={masked}
                                size="numeric"
                                className="text-muted-foreground"
                              />
                              <span className="text-xs text-muted-foreground">not in this bill</span>
                            </span>
                          </Row>
                        )}
                      </>
                    ) : (
                      <Row label="Status">
                        <span className="text-muted-foreground">
                          {dueDateHint(snapshot.daysUntilMostRecentDue)}
                        </span>
                      </Row>
                    )}
                  </div>
                  {canPayBill && (
                    <div className="mt-3">
                      <Button
                        type="button"
                        size="touch"
                        className="w-full"
                        onClick={() => setPayBillOpen(true)}
                      >
                        <CircleCheck className="size-4 mr-2" />
                        Pay bill
                      </Button>
                      <CreditCardPaymentDialog
                        open={payBillOpen}
                        onOpenChange={setPayBillOpen}
                        creditCardAccount={account}
                        accounts={allAccounts}
                        outstandingMinor={remainingMinor}
                        onPaid={() => {
                          setPayBillOpen(false);
                          onBillPaid?.();
                        }}
                      />
                    </div>
                  )}
                  {onGenerateStatement && (
                    <div className="mt-2">
                      <Button
                        type="button"
                        size="touch"
                        variant="outline"
                        className="w-full"
                        disabled={generatingStatement}
                        onClick={async () => {
                          setGeneratingStatement(true);
                          try { await onGenerateStatement(); } finally { setGeneratingStatement(false); }
                        }}
                      >
                        <RefreshCw className={["size-4 mr-2", generatingStatement ? "animate-spin" : ""].join(" ")} />
                        {generatingStatement ? "Generating…" : "Generate statement"}
                      </Button>
                    </div>
                  )}
                </>
              )}

              {statementHistory && statementHistory.length > 0 && (
                <>
                  <SectionHeading>Statement History</SectionHeading>
                  <div className="divide-y divide-border rounded-xl border bg-card px-4">
                    {statementHistory.map((stmt) => (
                      <StatementHistoryRow key={stmt.id} stmt={stmt} masked={masked} money={money} account={account} onLoadLines={onLoadStatementLines} />
                    ))}
                  </div>
                </>
              )}
            </>
          );
        })()}

        {isEpfo && <EpfoAccountDetailsBody accountId={account.id} currency={account.currency} masked={masked} />}
      </SheetContent>
    </Sheet>
  );
}

const OBLIGATION_STATUS_LABELS: Record<string, string> = {
  unpaid: "Unpaid",
  partial: "Partial",
  paid: "Paid",
};

function StatementHistoryRow({
  stmt,
  masked,
  money,
  account,
  onLoadLines,
}: {
  stmt: CreditCardObligation;
  masked: boolean;
  money: MoneyFactory;
  account: { currency: string };
  onLoadLines?: (obligationId: string) => Promise<StatementTransaction[]>;
}) {
  const [open, setOpen] = useState(false);
  const [lines, setLines] = useState<StatementTransaction[] | null>(null);
  const [linesLoading, setLinesLoading] = useState(false);
  const Chevron = open ? ChevronDown : ChevronRight;
  const statusLabel = OBLIGATION_STATUS_LABELS[stmt.status] ?? stmt.status;
  const statusClass = stmt.status === "paid" ? "text-success" : stmt.status === "unpaid" ? "text-warning" : "text-muted-foreground";

  async function handleToggle() {
    const next = !open;
    setOpen(next);
    if (next && lines === null && onLoadLines) {
      setLinesLoading(true);
      try { setLines(await onLoadLines(stmt.id)); }
      finally { setLinesLoading(false); }
    }
  }

  return (
    <div className="py-2">
      <button
        type="button"
        className="-mx-2 flex w-[calc(100%+1rem)] items-center justify-between rounded-md px-2 py-1.5 text-left hover:bg-muted/50"
        onClick={handleToggle}
        aria-expanded={open}
      >
        <span className="flex items-center gap-2">
          <Chevron className="size-4 text-muted-foreground shrink-0" aria-hidden="true" />
          <span className="text-sm">{formatDate(stmt.statementDate)}</span>
          <span className={`text-xs font-medium ${statusClass}`}>{statusLabel}</span>
        </span>
        <span className="text-sm tabular-nums">
          <Money value={money(stmt.statementBalanceMinor, account.currency)} masked={masked} size="numeric" className="text-muted-foreground" />
        </span>
      </button>
      {open && (
        <div className="mt-2 mb-1 ml-6 space-y-1 text-sm">
          <div className="flex justify-between text-muted-foreground">
            <span>Period</span>
            <span>{formatDate(stmt.periodStart)} – {formatDate(stmt.periodEnd)}</span>
          </div>
          {stmt.dueDate && (
            <div className="flex justify-between text-muted-foreground">
              <span>Due date</span>
              <span>{formatDate(stmt.dueDate)}</span>
            </div>
          )}
          <div className="flex justify-between text-muted-foreground">
            <span>Paid</span>
            <span><Money value={money(stmt.paidMinor, account.currency)} masked={masked} size="numeric" /></span>
          </div>
          {stmt.remainingMinor > 0 && (
            <div className="flex justify-between font-medium">
              <span>Remaining</span>
              <span><Money value={money(stmt.remainingMinor, account.currency)} masked={masked} size="numeric" /></span>
            </div>
          )}
          {onLoadLines && (
            <div className="pt-1">
              {linesLoading ? (
                <p className="text-xs text-muted-foreground">Loading transactions…</p>
              ) : lines && lines.length > 0 ? (
                <>
                  <div className="flex items-center gap-1.5 mb-1">
                    <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Transactions</span>
                    <span className={`text-xs ${stmt.finalizedAt ? "text-success" : "text-muted-foreground"}`}>
                      {stmt.finalizedAt ? "Finalized" : "Historical estimate"}
                    </span>
                  </div>
                  {lines.map((line) => (
                    <div key={line.id} className="flex justify-between text-muted-foreground text-xs py-0.5">
                      <span className="truncate max-w-[60%]">{line.merchant ?? line.itemName ?? "Unknown"}</span>
                      <Money value={money(line.amountMinor, account.currency)} masked={masked} size="numeric" />
                    </div>
                  ))}
                </>
              ) : lines?.length === 0 ? (
                <p className="text-xs text-muted-foreground">No transactions in this period.</p>
              ) : null}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

type MoneyFactory = (minor: number, currency?: string) => DomainMoney;

/**
 * One reserve row (Goals / Commitments / Loans / Card bills). Collapsed
 * by default; expands to a stack of per-item rows when a breakdown is
 * available. When the aggregate is zero the row shows "None" and the
 * chevron is suppressed, so an unused category never opens an empty
 * drawer. Button-based toggle keeps keyboard + screen-reader support
 * without any extra wiring.
 */
function ReserveSection({
  label,
  description,
  countLabel,
  aggregateMinor,
  hasBreakdown,
  expanded,
  onToggle,
  masked,
  money,
  children,
}: {
  label: string;
  description: string;
  countLabel: string | null;
  aggregateMinor: number;
  hasBreakdown: boolean;
  expanded: boolean;
  onToggle: () => void;
  masked: boolean;
  money: MoneyFactory;
  children: React.ReactNode;
}) {
  const canExpand = aggregateMinor > 0 && hasBreakdown;
  const Chevron = expanded ? ChevronDown : ChevronRight;

  if (aggregateMinor <= 0) {
    return (
      <div className="flex items-center justify-between py-2.5">
        <span className="text-sm text-muted-foreground">{label}</span>
        <span className="text-sm text-muted-foreground">None</span>
      </div>
    );
  }

  return (
    <div className="py-1">
      <button
        type="button"
        className={`-mx-2 flex w-[calc(100%+1rem)] items-center justify-between rounded-md px-2 py-2 text-left ${
          canExpand ? "hover:bg-muted/50" : "cursor-default"
        }`}
        onClick={canExpand ? onToggle : undefined}
        aria-expanded={canExpand ? expanded : undefined}
        aria-label={canExpand ? `Toggle ${label} breakdown` : label}
        disabled={!canExpand}
      >
        <span className="flex items-center gap-2">
          {canExpand ? <Chevron className="size-4 text-muted-foreground" aria-hidden="true" /> : null}
          <span className="text-sm text-muted-foreground">{label}</span>
          {countLabel ? (
            <span className="text-xs text-muted-foreground opacity-70">· {countLabel}</span>
          ) : null}
        </span>
        <Money
          value={money(aggregateMinor)}
          masked={masked}
          size="numeric"
          className="text-muted-foreground"
        />
      </button>
      {expanded ? (
        <>
          <p className="mb-2 px-1 text-xs text-muted-foreground">{description}</p>
          <div className="mb-2 space-y-2 rounded-lg bg-muted/30 p-2">{children}</div>
        </>
      ) : null}
    </div>
  );
}

function GoalBreakdownRow({
  item,
  masked,
  money,
}: {
  item: GoalReserveItem;
  masked: boolean;
  money: MoneyFactory;
}) {
  const remaining = Math.max(0, item.targetMinor - item.reservedMinor);
  return (
    <div className="rounded-md bg-background px-3 py-2 text-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium text-foreground">{item.name}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Target{" "}
            <Money value={money(item.targetMinor)} masked={masked} size="body" className="inline" />
            {item.targetDate ? ` · ${formatDate(item.targetDate)}` : ""}
          </p>
          {remaining > 0 ? (
            <p className="mt-0.5 text-xs text-muted-foreground">
              <Money value={money(remaining)} masked={masked} size="body" className="inline" /> remaining
            </p>
          ) : (
            <p className="mt-0.5 text-xs text-success">Target reached</p>
          )}
        </div>
        <div className="shrink-0 text-right">
          <Money value={money(item.reservedMinor)} masked={masked} size="numeric" />
          <p className="text-xs text-muted-foreground">protected</p>
        </div>
      </div>
    </div>
  );
}

function CommitmentBreakdownRow({
  item,
  todayIso,
  masked,
  money,
}: {
  item: CommitmentReserveItem;
  todayIso: string;
  masked: boolean;
  money: MoneyFactory;
}) {
  // Canonical preparation status is the SAME function Upcoming uses --
  // never a re-derivation in this component. Keeps the badge consistent
  // across every surface that explains a commitment's state.
  const prep = derivePreparationStatus({
    preparationDate: item.nextPaymentDate,
    todayIso,
    requiredMinor: item.nextPaymentAmountMinor,
    protectedMinor: item.nextOccurrenceReservedMinor,
    paymentAlreadyPaid: false,
  });

  const statusLabel =
    prep.kind === "ready"
      ? "Fully protected"
      : prep.kind === "preparation_behind"
      ? "Preparation behind"
      : prep.kind === "preparation_due"
      ? "Preparation due"
      : prep.kind === "payment_already_paid"
      ? "Payment recorded"
      : null;
  const statusClass =
    prep.kind === "ready" || prep.kind === "payment_already_paid"
      ? "text-success"
      : prep.kind === "preparation_behind"
      ? "text-warning"
      : "text-muted-foreground";

  return (
    <div className="rounded-md bg-background px-3 py-2 text-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium text-foreground">{item.name}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Next payment{" "}
            <Money value={money(item.nextPaymentAmountMinor)} masked={masked} size="body" className="inline" />
            {" · "}
            {formatDate(item.nextPaymentDate)}
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {formatFrequency(item.frequency)}
            {item.categoryName ? ` · ${item.categoryName}` : ""}
          </p>
          {statusLabel ? (
            <p className={`mt-0.5 text-xs font-medium ${statusClass}`}>{statusLabel}</p>
          ) : null}
        </div>
        <div className="shrink-0 text-right">
          <Money value={money(item.reservedMinor)} masked={masked} size="numeric" />
          <p className="text-xs text-muted-foreground">protected</p>
        </div>
      </div>
    </div>
  );
}

function CardBreakdownRow({
  detail,
  masked,
  money,
}: {
  detail: CardReserveDetail;
  masked: boolean;
  money: MoneyFactory;
}) {
  return (
    <div className="rounded-md bg-background px-3 py-2 text-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium text-foreground">{detail.creditCardName}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">Protected toward the next bill.</p>
        </div>
        <div className="shrink-0 text-right">
          <Money value={money(detail.reservedMinor)} masked={masked} size="numeric" />
          <p className="text-xs text-muted-foreground">reserved</p>
        </div>
      </div>
    </div>
  );
}

/** Converts a RecurrenceInterval / PaymentFrequency string ("quarterly", "every_6_months") to display text. Falls back to the raw string so new cadences surface rather than silently blanking. */
function formatFrequency(freq: string): string {
  const map: Record<string, string> = {
    monthly: "Monthly",
    quarterly: "Quarterly",
    yearly: "Yearly",
    weekly: "Weekly",
    biweekly: "Biweekly",
    daily: "Daily",
    one_time: "One time",
    every_2_months: "Every 2 months",
    every_6_months: "Every 6 months",
    every_2_years: "Every 2 years",
    every_3_years: "Every 3 years",
  };
  return map[freq] ?? freq;
}
