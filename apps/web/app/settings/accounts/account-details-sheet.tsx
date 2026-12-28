"use client";

import { useState } from "react";
import {
  derivePreparationStatus,
  deriveCreditCardPaymentStatus,
  formatAccountDisplayName,
  Money as DomainMoney,
  CARD_NETWORK_META,
  type CreditCardPaymentStatus,
} from "@spencare/domain-core";
import type { AccountRow, UnbilledCardActivity, CreditCardStatementDraft } from "@spencare/domain-application";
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
import { Landmark, Banknote, CreditCard, CircleCheck, ChevronDown, ChevronRight, Briefcase } from "lucide-react";
import type { CreditCardObligation, StatementTransaction } from "@spencare/domain-application";
import { EpfoAccountDetailsBody } from "./epfo-account-details-body";
import { CreditCardPaymentDialog } from "@/app/cash-flow/upcoming/credit-card-actions";
import { finalizeStatementAction, updateStatementReviewAction } from "./actions";

const CURRENCY = "INR";

function todayIsoLocal(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function todayIsoIst(): string {
  return new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

const PAYMENT_STATUS_LABELS: Record<CreditCardPaymentStatus, string> = {
  statement_closed: "Billed",
  due_soon: "Due soon",
  due_today: "Due today",
  overdue: "Overdue",
  paid: "Paid",
};


function formatDate(iso: string): string {
  const parts = iso.split("-").map(Number);
  const d = new Date(parts[0]!, parts[1]! - 1, parts[2]!);
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

function formatDateTimeIst(iso: string): string {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short",
  }).format(new Date(iso));
}

function ordinalSuffix(day: number): string {
  const lastTwo = day % 100;
  if (lastTwo >= 11 && lastTwo <= 13) return "th";
  return day % 10 === 1 ? "st" : day % 10 === 2 ? "nd" : day % 10 === 3 ? "rd" : "th";
}

function Row({ label, children, highlighted }: { label: string; children: React.ReactNode; highlighted?: boolean }) {
  return (
    <div className={["flex items-center justify-between py-2.5", highlighted ? "text-foreground font-medium" : ""].join(" ")}>
      <span className={highlighted ? "text-sm font-medium" : "text-sm text-muted-foreground"}>{label}</span>
      <span className={highlighted ? "text-sm font-semibold tabular-nums" : "text-sm tabular-nums"}>{children}</span>
    </div>
  );
}

function SectionHeading({ children, id }: { children: React.ReactNode; id?: string }) {
  return <h3 id={id} className="mt-5 mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{children}</h3>;
}

/** Plain, server-fetched billing status for the credit card currently being viewed (null while unknown/loading, or when billing days aren't configured). The paid/remaining fields are optional only because older server routes did not populate them; the current page.tsx fills them. */
export interface CreditCardBillingStatusView {
  statementBalanceMinor: number;
  paymentStatus: CreditCardPaymentStatus;
  obligationStatus: "unpaid" | "partial" | "paid";
  obligationId?: string;
  statementDate?: string;
  periodStart?: string;
  periodEnd?: string;
  generatedAt?: string;
  /** Bill due date (= most recently closed cycle's dueDate). Null when the card is new/no closed cycle yet. */
  dueDate?: string | null;
  /** Minor units already paid against this bill. */
  paidMinor?: number;
  /** Minor units still owed on this bill (0 when paid). */
  remainingMinor?: number;
  /** Due date of the next billing cycle, shown as "Next due 5 Nov" after payment. */
  nextBillDueDate?: string | null;
  /** ISO date when the currently-open cycle's statement closes (two-date model; equals nextBillDueDate in single-date mode). */
  nextStatementCloseDate?: string | null;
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
  /** Past obligation rows for this card, newest first. When supplied, a
   *  statement history section is shown. Only passed for credit card accounts. */
  statementHistory?: CreditCardObligation[];
  statementDrafts?: CreditCardStatementDraft[];
  /** Lazily loads the line items for a statement when the user expands it. */
  onLoadStatementLines?: (obligationId: string) => Promise<StatementTransaction[]>;
  onLoadUnbilledActivity?: (accountId: string) => Promise<UnbilledCardActivity | null>;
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
  statementHistory,
  statementDrafts,
  onLoadStatementLines,
  onLoadUnbilledActivity,
}: AccountDetailsSheetProps) {
  const [payBillOpen, setPayBillOpen] = useState(false);
  const [unbilledOpen, setUnbilledOpen] = useState(false);
  const [unbilledActivity, setUnbilledActivity] = useState<UnbilledCardActivity | null>(null);
  const [unbilledAccountId, setUnbilledAccountId] = useState<string | null>(null);
  const [unbilledLoading, setUnbilledLoading] = useState(false);
  const [unbilledError, setUnbilledError] = useState(false);
  const [billedOpen, setBilledOpen] = useState(false);
  const [billedLines, setBilledLines] = useState<StatementTransaction[] | null>(null);
  const [billedLoading, setBilledLoading] = useState(false);
  const [billedError, setBilledError] = useState(false);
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

  async function toggleUnbilledActivity() {
    if (!account) return;
    const opening = !unbilledOpen;
    setUnbilledOpen(opening);
    if (!opening || !onLoadUnbilledActivity || unbilledAccountId === account.id) return;
    setUnbilledLoading(true);
    setUnbilledError(false);
    try {
      setUnbilledActivity(await onLoadUnbilledActivity(account.id));
      setUnbilledAccountId(account.id);
    } catch {
      setUnbilledError(true);
    } finally {
      setUnbilledLoading(false);
    }
  }

  async function toggleBilledActivity() {
    const opening = !billedOpen;
    setBilledOpen(opening);
    if (!opening || billedLines !== null || !onLoadStatementLines || !billingStatus?.obligationId) return;
    setBilledLoading(true);
    setBilledError(false);
    try {
      setBilledLines(await onLoadStatementLines(billingStatus.obligationId));
    } catch {
      setBilledError(true);
    } finally {
      setBilledLoading(false);
    }
  }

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
            <div className="min-w-0 flex-1">
              <SheetTitle className="text-lg font-semibold">{formatAccountDisplayName(account)}</SheetTitle>
              {account.type === "credit_card" && account.card_network && (
                <p className="text-xs text-muted-foreground mt-0.5">
                  {account.card_network === "other"
                    ? "Credit card"
                    : `${CARD_NETWORK_META[account.card_network as keyof typeof CARD_NETWORK_META]?.label ?? account.card_network} credit card`}
                </p>
              )}
            </div>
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
          const outstanding = account.card_debt_minor;
          const isSharedMember = Boolean(account.credit_relationship_id);
          const limit = account.credit_limit_minor ?? 0;
          const available = account.available_credit_minor;
          // Use obligation row's authoritative paid/remaining; card debt includes
          // open-cycle spending and gives wrong answers once the user starts the next cycle.
          if (outstanding === undefined || (!isSharedMember && available === undefined)) {
            return <p className="text-sm text-muted-foreground">Credit details unavailable.</p>;
          }
          const paidMinor = billingStatus?.paidMinor ?? 0;
          const remainingMinor = billingStatus?.remainingMinor ?? outstanding;
          const issuerCreditMinor = account.issuer_credit_balance_minor ?? 0;
          const cashAdvanceMinor = account.cash_advance_pool_minor ?? 0;
          const bankSources = allAccounts.filter((a) => a.type === "bank" || a.type === "cash");
          const canPayBill = Boolean(billingStatus?.obligationId) && bankSources.length > 0 && remainingMinor > 0;
          return (
            <>
              <SectionHeading>Credit Card</SectionHeading>
              <div className="divide-y divide-border rounded-xl border bg-card px-4">
                {!isSharedMember && (
                  <>
                    <Row label="Credit limit">
                      {limit > 0 ? (
                        <Money value={money(limit, account.currency)} masked={masked} size="numeric" className="text-muted-foreground" />
                      ) : (
                        <span className="text-muted-foreground">Not set</span>
                      )}
                    </Row>
                    <Row label="Available credit">
                      {limit > 0 ? (
                        <Money value={money(available!, account.currency)} masked={masked} size="numeric" className="text-success" />
                      ) : (
                        <span className="text-muted-foreground">Set credit limit to see this</span>
                      )}
                    </Row>
                  </>
                )}
                {isSharedMember && (
                  <Row label="Credit limit">
                    <span className="text-muted-foreground">Managed by shared relationship</span>
                  </Row>
                )}
                {issuerCreditMinor > 0 && (
                  <Row label="Issuer credit">
                    <Money value={money(issuerCreditMinor, account.currency)} masked={masked} size="numeric" className="text-success" />
                  </Row>
                )}
                {cashAdvanceMinor > 0 && (
                  <Row label="Cash advance available">
                    <Money value={money(cashAdvanceMinor, account.currency)} masked={masked} size="numeric" className="text-success" />
                  </Row>
                )}
              </div>

              {!billingStatus && (
                <div className="mt-3 rounded-xl border bg-card p-4">
                  <p className="text-xs text-muted-foreground">Total outstanding</p>
                  <Money value={money(outstanding, account.currency)} masked={masked} size="numeric" className="mt-1 block text-lg font-semibold" />
                </div>
              )}

              {billingStatus && (
                <>
                  {statementDrafts?.map((draft) => (
                    <StatementReview key={draft.id} draft={draft} currency={account.currency} masked={masked} />
                  ))}
                  <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-3" aria-label="Credit card balance summary">
                    <div className="rounded-xl border bg-card p-3">
                      <p className="text-xs text-muted-foreground">Total outstanding</p>
                      <Money value={money(outstanding, account.currency)} masked={masked} size="numeric" className="mt-1 block text-base font-semibold" />
                      <p className="mt-1 text-[11px] text-muted-foreground">All billed and unbilled card debt</p>
                    </div>
                    <div className="rounded-xl border bg-card p-3">
                      <p className="text-xs text-muted-foreground">Current statement amount due</p>
                      <Money value={money(remainingMinor, account.currency)} masked={masked} size="numeric" className="mt-1 block text-base font-semibold" />
                      <p className="mt-1 text-[11px] text-muted-foreground">Remaining on the latest billed statement</p>
                    </div>
                    <div className="rounded-xl border bg-card p-3">
                      <p className="text-xs text-muted-foreground">Unbilled amount</p>
                      <Money value={money(billingStatus.openCycleBalanceMinor ?? 0, account.currency)} masked={masked} size="numeric" className="mt-1 block text-base font-semibold" />
                      <p className="mt-1 text-[11px] text-muted-foreground">Current open statement cycle</p>
                    </div>
                  </div>

                  <section aria-labelledby={`cc-billed-heading-${account.id}`}>
                    <SectionHeading id={`cc-billed-heading-${account.id}`}>Billed</SectionHeading>
                    <div className="divide-y divide-border rounded-xl border bg-card px-4">
                      <Row label="Statement amount">
                        <Money value={money(billingStatus.statementBalanceMinor, account.currency)} masked={masked} size="numeric" />
                      </Row>
                      <Row label="Statement date">
                        <span>{billingStatus.statementDate ? formatDate(billingStatus.statementDate) : "—"}</span>
                      </Row>
                      <Row label="Payment due date" highlighted>
                        <span>{billingStatus.dueDate ? formatDate(billingStatus.dueDate) : "—"}</span>
                      </Row>
                      <Row label="Payment status" highlighted>
                        <span>{PAYMENT_STATUS_LABELS[billingStatus.paymentStatus]}</span>
                      </Row>
                      <Row label="Paid">
                        <Money value={money(paidMinor, account.currency)} masked={masked} size="numeric" className="text-muted-foreground" />
                      </Row>
                      <Row label="Remaining">
                        <Money value={money(remainingMinor, account.currency)} masked={masked} size="numeric" />
                      </Row>
                      {billingStatus.periodStart && billingStatus.periodEnd && (
                        <Row label="Statement period">
                          <span>{formatDate(billingStatus.periodStart)} – {formatDate(billingStatus.periodEnd)}</span>
                        </Row>
                      )}
                      {account.payment_due_day != null && (
                        <Row label="Payment due day">
                          <span>
                            {account.payment_due_day === 32
                              ? "Last day of month"
                              : `${account.payment_due_day}${ordinalSuffix(account.payment_due_day)}`}
                          </span>
                        </Row>
                      )}
                      {account.statement_close_day != null && (
                        <Row label="Statement close day">
                          <span>
                            {account.statement_close_day === 32
                              ? "Last day of month"
                              : `${account.statement_close_day}${ordinalSuffix(account.statement_close_day)}`}
                          </span>
                        </Row>
                      )}
                      {billingStatus.generatedAt && (
                        <Row label="Generated">
                          <span>{formatDate(billingStatus.generatedAt.slice(0, 10))}</span>
                        </Row>
                      )}
                    </div>
                    {onLoadStatementLines && billingStatus.obligationId && (
                      <div className="mt-2 rounded-xl border bg-card px-4 py-3">
                        <div className="flex items-center justify-between gap-3">
                          <div>
                            <p className="text-sm font-medium">Billed transactions</p>
                            <p className="text-xs text-muted-foreground">Saved with this statement</p>
                          </div>
                          <Button type="button" size="sm" variant="outline" aria-expanded={billedOpen} onClick={toggleBilledActivity}>
                            {billedOpen ? "Hide" : "View"}
                          </Button>
                        </div>
                        {billedOpen && (
                          <div className="mt-3 space-y-2">
                            {billedLoading ? (
                              <p className="text-xs text-muted-foreground">Loading billed transactions…</p>
                            ) : billedError ? (
                              <p role="alert" className="text-xs text-destructive">Could not load billed transactions. Try again.</p>
                            ) : billedLines?.length ? (
                              billedLines.map((line) => (
                                <div key={line.id} className="flex items-center justify-between gap-3 text-xs">
                                  <span className="min-w-0 truncate text-muted-foreground">
                                    {line.merchant ?? line.itemName ?? "Card purchase"}
                                    <span className="ml-1 text-[10px]">{formatDateTimeIst(line.occurredAt)}</span>
                                  </span>
                                  <Money value={money(line.amountMinor, account.currency)} masked={masked} size="numeric" />
                                </div>
                              ))
                            ) : (
                              <p className="text-xs text-muted-foreground">No billed transactions in this statement.</p>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </section>

                  <section aria-labelledby={`cc-unbilled-heading-${account.id}`}>
                    <SectionHeading id={`cc-unbilled-heading-${account.id}`}>Unbilled</SectionHeading>
                    <div className="rounded-xl border bg-card px-4 py-3">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <p className="text-sm font-medium">Unbilled transactions</p>
                          <p className="text-xs text-muted-foreground">
                            Included in the next statement after the current cycle closes
                          </p>
                        </div>
                        <Button type="button" size="sm" variant="outline" aria-expanded={unbilledOpen} onClick={toggleUnbilledActivity}>
                          {unbilledOpen ? "Hide" : "View"}
                        </Button>
                      </div>
                      {unbilledOpen && (
                        <div className="mt-3 space-y-2">
                          {unbilledLoading ? (
                            <p className="text-xs text-muted-foreground">Loading open-cycle transactions…</p>
                          ) : unbilledError ? (
                            <p role="alert" className="text-xs text-destructive">Could not load unbilled transactions. Try again.</p>
                          ) : unbilledActivity?.transactions.length ? (
                            <>
                              <p className="text-xs text-muted-foreground">
                                {formatDate(unbilledActivity.periodStart)} – before {formatDate(unbilledActivity.periodEndExclusive)}
                              </p>
                              {unbilledActivity.transactions.map((line) => (
                                <div key={line.id} className="flex items-center justify-between gap-3 text-xs">
                                  <span className="min-w-0 truncate text-muted-foreground">
                                    {line.merchant ?? line.itemName ?? "Card purchase"}
                                    <span className="ml-1 text-[10px]">{formatDateTimeIst(line.occurredAt)}</span>
                                  </span>
                                  <Money value={money(line.amountMinor, account.currency)} masked={masked} size="numeric" />
                                </div>
                              ))}
                            </>
                          ) : (
                            <p className="text-xs text-muted-foreground">No unbilled purchases in the open cycle.</p>
                          )}
                        </div>
                      )}
                    </div>
                  </section>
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
                        masked={masked}
                        onPaid={() => {
                          setPayBillOpen(false);
                          onBillPaid?.();
                        }}
                      />
                    </div>
                  )}
                </>
              )}

              {statementHistory && (
                <section aria-labelledby={`cc-history-heading-${account.id}`}>
                  <SectionHeading id={`cc-history-heading-${account.id}`}>Statement History</SectionHeading>
                  <div className="divide-y divide-border rounded-xl border bg-card px-4">
                    {statementHistory.length > 0 ? statementHistory.map((stmt) => (
                      <StatementHistoryRow key={stmt.id} stmt={stmt} masked={masked} money={money} account={account} onLoadLines={onLoadStatementLines} />
                    )) : (
                      <p className="py-3 text-sm text-muted-foreground">No previous statements yet.</p>
                    )}
                  </div>
                </section>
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
  const paymentStatus = deriveCreditCardPaymentStatus({
    todayIso: todayIsoIst(),
    dueDate: stmt.dueDate,
    obligationStatus: stmt.status,
    statementBalanceMinor: stmt.statementBalanceMinor,
    remainingMinor: stmt.remainingMinor,
  });
  const statusLabel = paymentStatus === "overdue"
    ? "Overdue"
    : paymentStatus === "due_today"
      ? "Due today"
      : paymentStatus === "due_soon"
        ? "Due soon"
        : OBLIGATION_STATUS_LABELS[stmt.status] ?? stmt.status;
  const statusClass = stmt.status === "paid" || stmt.remainingMinor === 0
    ? "text-success"
    : paymentStatus === "overdue"
      ? "text-destructive"
      : stmt.status === "unpaid"
        ? "text-warning"
        : "text-muted-foreground";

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
          {stmt.generatedAt && (
            <div className="flex justify-between text-muted-foreground">
              <span>Generated</span>
              <span>{formatDate(stmt.generatedAt.slice(0, 10))}</span>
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
                  </div>
                  {lines.map((line) => (
                    <div key={line.id} className="flex justify-between text-muted-foreground text-xs py-0.5">
                      <span className="min-w-0 max-w-[60%] truncate">
                        {line.merchant ?? line.itemName ?? "Unknown"}
                        <span className="ml-1 text-[10px]">{formatDateTimeIst(line.occurredAt)}</span>
                      </span>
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

function StatementReview({
  draft,
  currency,
  masked,
}: {
  draft: CreditCardStatementDraft;
  currency: string;
  masked: boolean;
}) {
  const [selections, setSelections] = useState<Record<string, boolean>>(
    () => Object.fromEntries(draft.items.filter((item) => item.reviewRequired).map((item) => [item.draftItemId, item.isBilled])),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const money = (minor: number) => DomainMoney.fromMinorUnits(BigInt(minor), currency);
  const dateTime = (timestamp: string) => new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short",
  }).format(new Date(timestamp));
  async function confirmStatement() {
    if (!window.confirm("Confirm this statement? Its amount and transaction membership will then be final and cannot be changed.")) return;
    setBusy(true);
    setError(null);
    try {
      await updateStatementReviewAction(draft.id, Object.entries(selections).map(([itemId, isBilled]) => ({ itemId, isBilled })));
      await finalizeStatementAction(draft.id);
    } catch {
      setError("Could not finalize this statement. Your selections are preserved; please try again.");
    } finally {
      setBusy(false);
    }
  }
  async function changeSelection(itemId: string, isBilled: boolean) {
    const next = { ...selections, [itemId]: isBilled };
    setSelections(next);
    try {
      await updateStatementReviewAction(
        draft.id,
        Object.entries(next).map(([selectionId, selected]) => ({ itemId: selectionId, isBilled: selected })),
      );
    } catch {
      setError("Could not save this selection. It may not survive a refresh; try again.");
    }
  }
  return (
    <section className="mt-4 rounded-xl border border-primary/30 bg-card p-4" aria-labelledby={`statement-review-${draft.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 id={`statement-review-${draft.id}`} className="text-sm font-semibold">Review statement · {formatDate(draft.statementDate)}</h3>
          <p className="text-xs text-muted-foreground">Choose how to classify transactions on the statement date, then confirm.</p>
        </div>
        <span className="text-xs text-muted-foreground">Due {formatDate(draft.dueDate)}</span>
      </div>
      {draft.items.length ? (
        <div className="mt-3 divide-y divide-border">
          {draft.items.map((item) => (
            <div key={item.draftItemId} className="flex flex-wrap items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <p className="truncate text-sm">{item.merchant ?? item.itemName ?? "Card purchase"}{item.carriedForward ? " · carried forward" : ""}</p>
                <p className="text-xs text-muted-foreground">{dateTime(item.occurredAt)}</p>
              </div>
              <div className="flex items-center gap-3">
                <Money value={money(item.amountMinor)} masked={masked} size="numeric" />
                {item.reviewRequired ? (
                  <label className="flex min-h-11 items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={selections[item.draftItemId] ?? item.isBilled}
                      onChange={(event) => void changeSelection(item.draftItemId, event.target.checked)}
                      aria-label={`Billed: ${item.merchant ?? item.itemName ?? "Card purchase"} at ${dateTime(item.occurredAt)}`}
                    />
                    Billed
                  </label>
                ) : (
                  <span className="text-xs text-muted-foreground">{item.isBilled ? "Billed" : "Unbilled"}</span>
                )}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <p className="mt-3 text-sm text-muted-foreground">No transactions in this statement cycle.</p>
      )}
      {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
      <Button type="button" className="mt-3 w-full sm:w-auto" disabled={busy} onClick={confirmStatement}>
        {busy ? "Finalizing…" : "Confirm statement"}
      </Button>
    </section>
  );
}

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
