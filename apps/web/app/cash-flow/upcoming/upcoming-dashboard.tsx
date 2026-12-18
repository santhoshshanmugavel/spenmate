"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { CalendarClock, CreditCard, LayoutList, Pause, Pencil, Play, Plus, ShieldCheck, Target, Trash2, Zap } from "lucide-react";
import {
  Money as DomainMoney,
  derivePreparationStatus,
  type PreparationStatus,
  type ReserveStatusResult,
} from "@spencare/domain-core";
import type {
  PlannedCommitmentRow,
  AccountRow,
  CategoryRow,
  UpcomingEvent,
  BillPredictionWithDefinition,
  BillDefinitionRow,
  GoalRow,
} from "@spencare/domain-application";


import { MerchantIdentity } from "@/components/spencare/merchant-identity";
import type { MerchantDisplay } from "@/lib/merchant-display";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ListRow } from "@/components/spencare/list-row";
import { Money } from "@/components/spencare/money";
import { EmptyState } from "@/components/spencare/empty-state";
import { CommitmentSheet } from "./commitment-sheet";
import { CommitmentActions } from "./commitment-actions";
import { PrepProtectActions } from "./prep-protect-actions";
import { PrepUnprotectActions } from "./prep-unprotect-actions";
import { ProjectedItemActions } from "./projected-item-actions";
import { CreditCardPaymentDialog } from "./credit-card-actions";
import { BillNowSheet } from "../bills/bill-now-sheet";
import { EditBillSheet } from "../bills/edit-bill-sheet";
import { getBillAction } from "../bills/actions";
import { deleteCommitmentAction } from "../commitments/actions";
import { ContributeSheet } from "@/app/goals/contribute-sheet";
import { toastError } from "@/lib/toast";
import { minorUnitsToDisplay } from "@/lib/money-input";

const CURRENCY = "INR";

function formatDate(iso: string): string {
  return new Date(iso + "T00:00:00Z").toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

function todayLocalIso(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function formatDateHeading(iso: string): string {
  const parts = iso.split("-").map(Number);
  const d = new Date(parts[0]!, parts[1]! - 1, parts[2]!);
  const day = d.getDate();
  const month = d.toLocaleDateString("en-IN", { month: "long" });
  const weekday = d.toLocaleDateString("en-IN", { weekday: "long" });
  return `${day} ${month} · ${weekday}`;
}

function daysUntil(isoDate: string): number {
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const due = new Date(isoDate + "T00:00:00Z");
  return Math.round((due.getTime() - today.getTime()) / 86_400_000);
}

function DueDateLabel({ isoDate }: { isoDate: string }) {
  const days = daysUntil(isoDate);
  if (days < 0)
    return <span className="text-xs font-medium text-destructive">Overdue {formatDate(isoDate)}</span>;
  if (days === 0)
    return <span className="text-xs font-medium text-warning">Due today</span>;
  if (days <= 7)
    return <span className="text-xs font-medium text-warning">Due {formatDate(isoDate)}</span>;
  return <span className="text-xs text-muted-foreground">{formatDate(isoDate)}</span>;
}

/**
 * Preparation-side status badge for a commitment's "set aside" row.
 * Deliberately DISTINCT from DueDateLabel above (which is for actual
 * payment due dates): a preparation milestone being past its date is
 * NOT a payment overdue. "Ready" is a success state even when the
 * preparation date has slipped, and the past-date-not-protected case
 * surfaces as a warning "Preparation behind", never as a red
 * "Overdue". Copy follows the Upcoming preparation spec verbatim.
 */
function PreparationStatusLabel({
  status,
  nextPaymentDate,
  currency = CURRENCY,
}: {
  status: PreparationStatus;
  nextPaymentDate: string | null;
  currency?: string;
}) {
  const nextPaymentText = nextPaymentDate ? `Next payment · ${formatDate(nextPaymentDate)}` : null;

  if (status.kind === "ready") {
    return (
      <>
        {nextPaymentText ? (
          <span className="text-xs text-muted-foreground">{nextPaymentText}</span>
        ) : null}
        <span className="inline-flex items-center gap-1 text-xs font-medium text-success">
          <ShieldCheck className="size-3" aria-hidden="true" />
          Fully protected
        </span>
      </>
    );
  }

  if (status.kind === "payment_already_paid") {
    return (
      <span className="text-xs font-medium text-success">Payment recorded</span>
    );
  }

  if (status.kind === "not_applicable") {
    return nextPaymentText ? (
      <span className="text-xs text-muted-foreground">{nextPaymentText}</span>
    ) : null;
  }

  // preparation_due | preparation_behind
  const remainingText = `${minorUnitsToDisplay(status.remainingMinor, currency)} still to protect`;
  const stateText =
    status.kind === "preparation_behind"
      ? "Preparation behind"
      : status.daysUntilPreparation === 0
      ? "Set aside today"
      : `Set aside by ${formatDate(stepDateString(status.daysUntilPreparation))}`;
  const stateClass =
    status.kind === "preparation_behind" ? "text-warning" : "text-muted-foreground";

  return (
    <>
      {nextPaymentText ? (
        <span className="text-xs text-muted-foreground">{nextPaymentText}</span>
      ) : null}
      <span className={`text-xs font-medium ${stateClass}`}>{stateText}</span>
      <span className="text-xs text-muted-foreground">{remainingText}</span>
    </>
  );
}

/** Helper so PreparationStatusLabel can show "Set aside by DD MMM" without re-deriving the preparation date from scratch. The signed daysUntilPreparation already comes from the pure status call. */
function stepDateString(daysFromToday: number): string {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + daysFromToday);
  return d.toISOString().slice(0, 10);
}

function ReserveLabel({ rs, currency = CURRENCY }: { rs: ReserveStatusResult; currency?: string }) {
  switch (rs.status) {
    case "paid":
      return <span className="text-xs font-medium text-success">{rs.label}</span>;
    case "fully_reserved":
      return <span className="text-xs font-medium text-success">Fully reserved</span>;
    case "partially_reserved":
      return (
        <span className="text-xs text-warning">
          {minorUnitsToDisplay(rs.shortfallMinor, currency)} still to reserve
        </span>
      );
    case "overdue":
      return <span className="text-xs font-medium text-destructive">Overdue</span>;
    case "due_today":
      return <span className="text-xs font-medium text-warning">Due today</span>;
    case "due_soon":
      return <span className="text-xs text-warning">Due soon</span>;
    case "needs_funding":
      return <span className="text-xs text-muted-foreground">Needs funding</span>;
    case "no_reserve_account":
      return null;
    default:
      return null;
  }
}


// ── Month navigation ──────────────────────────────────────────────────────────

interface MonthKey {
  key: string;
  label: string;
  shortLabel: string;
}

function buildMonths(fromDate: Date, count: number): MonthKey[] {
  const months: MonthKey[] = [];
  for (let i = 0; i < count; i++) {
    const d = new Date(fromDate.getFullYear(), fromDate.getMonth() + i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const label = d.toLocaleDateString("en-IN", { month: "short", year: "numeric" });
    const shortLabel = d.toLocaleDateString("en-IN", { month: "short" });
    months.push({ key, label, shortLabel });
  }
  return months;
}

function isoToMonthKey(iso: string): string {
  return iso.slice(0, 7);
}

// ── Dashboard ─────────────────────────────────────────────────────────────────

export function UpcomingDashboard({
  events,
  commitments,
  bills = [],
  accounts,
  goals = [],
  contributionEligibleAccounts = [],
  categories,
  masked,
  merchantById = {},
}: {
  events: UpcomingEvent[];
  commitments: PlannedCommitmentRow[];
  bills?: BillPredictionWithDefinition[];
  accounts: AccountRow[];
  goals?: GoalRow[];
  contributionEligibleAccounts?: AccountRow[];
  categories: CategoryRow[];
  masked: boolean;
  merchantById?: Record<string, MerchantDisplay>;
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [commitmentSheetOpen, setCommitmentSheetOpen] = useState(false);
  const [editingCommitment, setEditingCommitment] = useState<PlannedCommitmentRow | null>(null);
  const [activeView, setActiveView] = useState<"upcoming" | "manage">("upcoming");
  const [ccPayOpen, setCcPayOpen] = useState(false);
  const [ccPayAccount, setCcPayAccount] = useState<AccountRow | null>(null);
  const [ccPayOutstandingMinor, setCcPayOutstandingMinor] = useState(0);
  const [payingBill, setPayingBill] = useState<BillPredictionWithDefinition | null>(null);
  const [editingBill, setEditingBill] = useState<BillDefinitionRow | null>(null);
  const [contributingGoal, setContributingGoal] = useState<GoalRow | null>(null);
  const [contributionAmountMinor, setContributionAmountMinor] = useState(0);
  const [contributingOccurrence, setContributingOccurrence] = useState<{ planId: string; dueDate: string } | null>(null);

  const commitmentById = new Map(commitments.map((c) => [c.id, c]));
  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const goalById = new Map(goals.map((g) => [g.id, g]));
  const categoryById = new Map(categories.map((c) => [c.id, c]));
  const bankCashAccounts = accounts.filter((a) => (a.type === "bank" || a.type === "cash") && !a.is_archived);

  function refresh() {
    startTransition(() => router.refresh());
  }

  // Month navigation: dynamic — covers all event months, minimum 12
  const today = new Date();
  const currentMonthKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}`;
  const latestEventMonthKey = events.reduce((acc, ev) => {
    const mk = isoToMonthKey(ev.date);
    return mk > acc ? mk : acc;
  }, currentMonthKey);
  const latestDate = new Date(latestEventMonthKey + "-01");
  const monthsNeeded = Math.max(12,
    (latestDate.getFullYear() - today.getFullYear()) * 12 +
    (latestDate.getMonth() - today.getMonth()) + 2,
  );
  const months = buildMonths(today, monthsNeeded);
  const [selectedMonthKey, setSelectedMonthKey] = useState(currentMonthKey);

  // Count events per month for the tab badges (includes bills)
  const countByMonth = new Map<string, number>();
  for (const ev of events) {
    const mk = isoToMonthKey(ev.date);
    countByMonth.set(mk, (countByMonth.get(mk) ?? 0) + 1);
  }
  for (const b of bills) {
    const mk = isoToMonthKey(b.expected_date);
    // Overdue bills (past months) are surfaced in the current month tab
    const effectiveMk = mk < currentMonthKey ? currentMonthKey : mk;
    countByMonth.set(effectiveMk, (countByMonth.get(effectiveMk) ?? 0) + 1);
  }

  // Events for the selected month, sorted by date
  const selectedEvents = events
    .filter((ev) => isoToMonthKey(ev.date) === selectedMonthKey)
    .sort((a, b) => a.date.localeCompare(b.date));

  const hasAnything = events.length > 0 || bills.length > 0;

  // Build a lookup: commitmentId+preparationForDate -> payment event (for PrepProtectActions)
  const paymentEventByKey = new Map<string, UpcomingEvent>();
  for (const ev of events) {
    if (ev.kind === "commitment_payment") {
      paymentEventByKey.set(`${ev.sourceId}:${ev.date}`, ev);
    }
  }

  // Month summary
  const monthSummary = (() => {
    let paymentsDue = 0;
    let toProtect = 0;
    let preparationDue = 0;
    for (const ev of selectedEvents) {
      if (ev.kind === "commitment_payment") {
        paymentsDue += ev.amountMinor;
      }
      if (ev.kind === "commitment_payment" && ev.reserveAccountId) {
        const shortfall = ev.amountMinor - (ev.reservedMinor ?? 0);
        if (shortfall > 0) toProtect += shortfall;
      }
      if (ev.kind === "commitment_preparation") {
        preparationDue += ev.amountMinor;
      }
    }
    return { paymentsDue, toProtect, preparationDue };
  })();

  // Bills to show in the selected month tab.
  // Current month: includes all open/overdue bills (even those past-due from earlier dates).
  // Future months: only bills with expected_date in that month.
  const selectedBills = bills.filter((b) => {
    const mk = isoToMonthKey(b.expected_date);
    if (selectedMonthKey === currentMonthKey) return mk <= currentMonthKey;
    return mk === selectedMonthKey;
  }).sort((a, b) => a.expected_date.localeCompare(b.expected_date));

  async function openBillEdit(billDefinitionId: string) {
    const bill = await getBillAction(billDefinitionId);
    if (!bill) {
      toastError("That bill no longer exists.");
      return;
    }
    setEditingBill(bill);
  }

  const renderBill = (b: BillPredictionWithDefinition) => {
    const amountMinor = b.expected_amount_minor;
    const billCategory = b.bill_definitions.category_id ? categoryById.get(b.bill_definitions.category_id) : null;
    return (
      <div key={b.id} className="space-y-1">
        <ListRow
          icon={<MerchantIdentity canonicalName={b.bill_definitions.merchant_pattern} logoUrl={merchantById[b.bill_definitions.merchant_identity_id ?? b.id]?.logo_url ?? null} size="sm" categoryIconName={billCategory?.icon} />}
          title={b.bill_definitions.merchant_pattern}
          subtitle={
            <DueDateLabel isoDate={b.expected_date} />
          }
          trailing={
            <div className="flex items-center gap-1">
              {amountMinor != null ? (
                <Money
                  value={DomainMoney.fromMinorUnits(BigInt(amountMinor), CURRENCY)}
                  masked={masked}
                  size="numeric"
                />
              ) : (
                <span className="text-xs text-muted-foreground">Amount varies</span>
              )}
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => openBillEdit(b.bill_definition_id)}
              >
                Edit
              </Button>
            </div>
          }
        />
        <div className="flex justify-end px-3">
          <Button size="sm" variant="outline" onClick={() => setPayingBill(b)}>
            Bill Now
          </Button>
        </div>
      </div>
    );
  };

  const renderEvent = (ev: UpcomingEvent) => {
    if (ev.kind === "commitment_payment") {
      const commitment = commitmentById.get(ev.sourceId);
      const paymentAccount = ev.paymentAccountId ? accountById.get(ev.paymentAccountId) : null;
      const isCredit = paymentAccount?.type === "credit_card";
      const category = ev.categoryId ? categoryById.get(ev.categoryId) : null;

      const occurrenceId = ev.occurrenceId;
      const reservedMinor = ev.reservedMinor ?? 0;

      // Build a minimal occ shape for CommitmentActions (persisted events only).
      // CommitmentActions uses: occ.id, occ.amount_minor, occ.reserved_minor, occ.due_date.
      // planned_commitments is required by the type but CommitmentActions uses the
      // separate `commitment` prop instead.
      const fakeOcc = occurrenceId && commitment ? ({
        id: occurrenceId,
        commitment_id: ev.sourceId,
        due_date: ev.date,
        amount_minor: ev.amountMinor,
        reserved_minor: reservedMinor,
        status: ev.occurrenceStatus ?? "upcoming",
        planned_commitments: {
          name: commitment.name,
          category_id: commitment.category_id,
          payment_frequency: commitment.payment_frequency,
          payment_account_id: commitment.payment_account_id,
          reserve_account_id: commitment.reserve_account_id,
          funding_account_id: commitment.funding_account_id ?? null,
          deleted_at: commitment.deleted_at,
        },
        user_id: "",
        matched_transaction_id: null,
        paid_at: null,
        created_at: "",
        updated_at: "",
      } as unknown as Parameters<typeof CommitmentActions>[0]["occ"]) : null;

      const rs = ev.reserveStatus;
      return (
        <ListRow
          key={ev.id}
          icon={<MerchantIdentity canonicalName={ev.title} logoUrl={merchantById[commitmentById.get(ev.sourceId)?.merchant_identity_id ?? (commitmentById.get(ev.sourceId)?.id ?? "")]?.logo_url ?? null} size="sm" categoryIconName={category?.icon} />}
          title={ev.title}
          subtitle={
            <span className="flex flex-wrap items-center gap-2">
              <DueDateLabel isoDate={ev.date} />
              {category && (
                <span className="text-xs text-muted-foreground">{category.name}</span>
              )}
              {rs ? (
                <ReserveLabel rs={rs} />
              ) : isCredit ? (
                <span className="text-xs text-muted-foreground">Credit card</span>
              ) : null}
              {paymentAccount && (
                <span className="text-xs text-muted-foreground">via {paymentAccount.name}</span>
              )}
              {ev.autoPayEnabled && ev.occurrenceStatus === "upcoming" && (
                <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium bg-success/10 text-success">
                  <Zap className="size-3 mr-0.5" />
                  Auto-record
                </span>
              )}
            </span>
          }
          trailing={
            <div className="flex items-center gap-1">
              <Money
                value={DomainMoney.fromMinorUnits(BigInt(ev.amountMinor), CURRENCY)}
                masked={masked}
                size="numeric"
              />
              {fakeOcc && commitment ? (
                <CommitmentActions
                  occ={fakeOcc}
                  commitment={commitment}
                  accounts={accounts}
                  categories={categories}
                  masked={masked}
                  onChanged={refresh}
                />
              ) : commitment ? (
                <ProjectedItemActions
                  commitment={commitment}
                  accounts={accounts}
                  categories={categories}
                  onChanged={refresh}
                />
              ) : null}
            </div>
          }
        />
      );
    }

    if (ev.kind === "commitment_preparation") {
      const commitment = commitmentById.get(ev.sourceId);
      const category = ev.categoryId ? categoryById.get(ev.categoryId) : null;
      const occurrenceId = ev.preparationForOccurrenceId;
      const reserveAccountId = ev.reserveAccountId;
      const reserveAccount = reserveAccountId ? (accountById.get(reserveAccountId) ?? null) : null;

      // Find the corresponding payment event for reserved/total amounts
      // AND for the "has the payment already been matched" check that
      // feeds derivePreparationStatus. A paymentEv with reservedMinor
      // == amountMinor is NOT the same as paid: it just means fully
      // reserved. We only treat it as paid when the projection
      // explicitly says so (future enrichment: match on
      // ReserveStatusResult.status === "paid").
      const paymentEv = ev.preparationForDate
        ? paymentEventByKey.get(`${ev.sourceId}:${ev.preparationForDate}`)
        : undefined;
      const currentReserved = paymentEv?.reservedMinor ?? 0;
      const totalNeeded = paymentEv?.amountMinor ?? ev.amountMinor;

      // Canonical preparation status. The signed daysUntilPreparation
      // on the result lets the label show "Set aside today" vs
      // "Preparation behind" without this component re-doing any
      // date math.
      const prepStatus = derivePreparationStatus({
        preparationDate: ev.date,
        todayIso: todayLocalIso(),
        requiredMinor: totalNeeded,
        protectedMinor: currentReserved,
        paymentAlreadyPaid: paymentEv?.occurrenceStatus === "paid",
        preparationNotPlanned: reserveAccountId == null,
      });

      // Fully protected: compact row with optional unprotect
      if (prepStatus.kind === "ready") {
        return (
          <div
            key={ev.id}
            className="flex items-center gap-2.5 px-3 py-2.5 text-muted-foreground/70"
          >
            <ShieldCheck className="size-3.5 text-success shrink-0" aria-hidden />
            <span className="flex-1 text-xs truncate">{ev.title}</span>
            <span className="text-xs font-medium text-success whitespace-nowrap">Fully protected</span>
            <Money
              value={DomainMoney.fromMinorUnits(BigInt(ev.amountMinor), CURRENCY)}
              masked={masked}
              size="numeric"
              className="text-xs text-muted-foreground"
            />
            {occurrenceId && commitment && (
              <PrepUnprotectActions
                occurrenceId={occurrenceId}
                commitmentId={ev.sourceId}
                amountMinor={ev.amountMinor}
                commitment={commitment}
                onChanged={refresh}
              />
            )}
          </div>
        );
      }

      return (
        <ListRow
          key={ev.id}
          icon={<MerchantIdentity canonicalName={ev.title} logoUrl={merchantById[commitment?.merchant_identity_id ?? (commitment?.id ?? "")]?.logo_url ?? null} size="sm" categoryIconName={category?.icon} />}
          title={
            <span className="flex items-center gap-1.5">
              <span>{ev.title}</span>
              <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300">
                <ShieldCheck className="size-3 mr-0.5" />
                Saving
              </span>
            </span>
          }
          subtitle={
            <span className="flex flex-wrap items-center gap-2">
              <PreparationStatusLabel
                status={prepStatus}
                nextPaymentDate={ev.preparationForDate ?? null}
              />
              {currentReserved > 0 ? (
                <span className="text-xs text-muted-foreground">
                  {minorUnitsToDisplay(Math.min(currentReserved, totalNeeded), CURRENCY)} / {minorUnitsToDisplay(totalNeeded, CURRENCY)} protected
                </span>
              ) : null}
            </span>
          }
          trailing={
            <div className="flex items-center gap-2">
              <Money
                value={DomainMoney.fromMinorUnits(BigInt(ev.amountMinor), CURRENCY)}
                masked={masked}
                size="numeric"
                className="text-muted-foreground"
              />
              {occurrenceId && commitment && (
                <PrepProtectActions
                  occurrenceId={occurrenceId}
                  commitmentId={ev.sourceId}
                  occurrenceReservedMinor={currentReserved}
                  occurrenceAmountMinor={totalNeeded}
                  savingAmountMinor={ev.amountMinor}
                  commitment={commitment}
                  reserveAccount={reserveAccount}
                  bankCashAccounts={bankCashAccounts}
                  onChanged={refresh}
                />
              )}
            </div>
          }
        />
      );
    }

    if (ev.kind === "goal_contribution") {
      const goal = goalById.get(ev.sourceId);
      return (
        <ListRow
          key={ev.id}
          icon={<Target className="size-4 text-muted-foreground" />}
          title={ev.title}
          subtitle={
            <span className="flex flex-wrap items-center gap-2">
              <DueDateLabel isoDate={ev.date} />
              {ev.subtitle && (
                <span className="text-xs text-muted-foreground">{ev.subtitle}</span>
              )}
            </span>
          }
          trailing={
            <div className="flex items-center gap-1">
              <Money
                value={DomainMoney.fromMinorUnits(BigInt(ev.amountMinor), CURRENCY)}
                masked={masked}
                size="numeric"
                className="text-muted-foreground"
              />
              {goal && ev.goalPlanId && goal.status === "active" && contributionEligibleAccounts.length > 0 ? (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs"
                  onClick={() => {
                    setContributionAmountMinor(ev.amountMinor);
                    setContributingOccurrence({ planId: ev.goalPlanId!, dueDate: ev.date });
                    setContributingGoal(goal);
                  }}
                >
                  Add cash
                </Button>
              ) : null}
            </div>
          }
        />
      );
    }

    if (ev.kind === "credit_card_statement" || ev.kind === "credit_card_payment") {
      const isCcPayment = ev.kind === "credit_card_payment";
      const ccAccount = accountById.get(ev.sourceId);
      return (
        <ListRow
          key={ev.id}
          icon={<CreditCard className="size-4 text-muted-foreground" />}
          title={ev.title}
          subtitle={
            <span className="flex flex-wrap items-center gap-2">
              <DueDateLabel isoDate={ev.date} />
              {ev.subtitle && (
                <span className="text-xs text-muted-foreground">{ev.subtitle}</span>
              )}
            </span>
          }
          trailing={
            <div className="flex items-center gap-1">
              {ev.amountMinor > 0 ? (
                <Money
                  value={DomainMoney.fromMinorUnits(BigInt(ev.amountMinor), ev.currency)}
                  masked={masked}
                  size="numeric"
                  className={isCcPayment ? undefined : "text-muted-foreground"}
                />
              ) : (
                <span className="text-xs text-muted-foreground">Amount varies</span>
              )}
              {isCcPayment && ccAccount && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs"
                  onClick={() => {
                    setCcPayAccount(ccAccount);
                    setCcPayOutstandingMinor(ev.amountMinor);
                    setCcPayOpen(true);
                  }}
                >
                  Pay
                </Button>
              )}
            </div>
          }
        />
      );
    }

    return null;
  };

  const dateGroups: [string, UpcomingEvent[]][] = (() => {
    const map = new Map<string, UpcomingEvent[]>();
    for (const ev of selectedEvents) {
      const grp = map.get(ev.date);
      if (grp) {
        grp.push(ev);
      } else {
        map.set(ev.date, [ev]);
      }
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
  })();

  // ── Manage Commitments view ───────────────────────────────────────────────
  const activeCommitments = commitments.filter((c) => c.status === "active" && !c.deleted_at);
  const pausedCommitments = commitments.filter((c) => c.status === "paused" && !c.deleted_at);

  // For each commitment, find the next upcoming payment event's reserved amount
  const nextPaymentReservedByCommitmentId = new Map<string, { reservedMinor: number; amountMinor: number }>();
  for (const ev of events) {
    if (ev.kind === "commitment_payment" && !nextPaymentReservedByCommitmentId.has(ev.sourceId)) {
      nextPaymentReservedByCommitmentId.set(ev.sourceId, {
        reservedMinor: ev.reservedMinor ?? 0,
        amountMinor: ev.amountMinor,
      });
    }
  }

  function PAYMENT_FREQ_LABEL(freq: string): string {
    const map: Record<string, string> = {
      monthly: "Monthly", quarterly: "Quarterly", yearly: "Yearly",
      weekly: "Weekly", biweekly: "Biweekly", daily: "Daily",
      one_time: "One-time", irregular: "Irregular",
    };
    return map[freq] ?? freq;
  }

  function renderManageCommitmentCard(c: PlannedCommitmentRow) {
    const paymentAccount = c.payment_account_id ? accountById.get(c.payment_account_id) : null;
    const reserveAccount = c.reserve_account_id ? accountById.get(c.reserve_account_id) : null;
    const nextPayment = nextPaymentReservedByCommitmentId.get(c.id);
    const reservedMinor = nextPayment?.reservedMinor ?? 0;
    const amountMinor = nextPayment?.amountMinor ?? c.amount_minor;
    const progressPct = amountMinor > 0 ? Math.min(100, Math.round((reservedMinor / amountMinor) * 100)) : 0;
    const isFullyProtected = reservedMinor >= amountMinor && amountMinor > 0;
    const toProtectMinor = Math.max(0, amountMinor - reservedMinor);
    const isPaused = c.status === "paused";
    const commitmentMerchant = merchantById[c.merchant_identity_id ?? c.id];
    const commitmentCategory = categories.find(cat => cat.id === c.category_id);

    const accountChips: string[] = [];
    if (paymentAccount) accountChips.push(`Pay · ${paymentAccount.name}`);
    if (reserveAccount) accountChips.push(`Reserve · ${reserveAccount.name}`);
    if (c.saving_cadence && c.saving_amount_minor != null) {
      accountChips.push(`Save ₹${minorUnitsToDisplay(c.saving_amount_minor, CURRENCY)}/${PAYMENT_FREQ_LABEL(c.saving_cadence).toLowerCase()}`);
    }

    return (
      <div
        key={c.id}
        className={[
          "rounded-xl border bg-card px-4 py-3 space-y-2",
          isPaused ? "border-l-2 border-l-muted-foreground/40 opacity-70" : "",
        ].join(" ")}
      >
        {/* Row 1: name · amount · edit */}
        <div className="flex items-center gap-2">
          <MerchantIdentity
            size="sm"
            logoUrl={commitmentMerchant?.logo_url ?? null}
            canonicalName={c.name}
            categoryIconName={commitmentCategory?.icon ?? null}
            className="shrink-0"
          />
          <span className="flex-1 min-w-0 text-sm font-medium text-foreground truncate">{c.name}</span>
          <Money
            value={DomainMoney.fromMinorUnits(BigInt(c.amount_minor), CURRENCY)}
            masked={masked}
            size="numeric"
            className="text-sm font-semibold shrink-0"
          />
          <Button
            variant="ghost"
            size="icon"
            className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
            aria-label="Edit commitment"
            onClick={() => setEditingCommitment(c)}
          >
            <Pencil className="size-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-7 shrink-0 text-muted-foreground hover:text-destructive"
            aria-label="Delete commitment"
            onClick={async () => {
              if (!window.confirm(`Delete "${c.name}"? This cannot be undone.`)) return;
              const res = await deleteCommitmentAction(c.id);
              if (!res.ok) toastError(res.error.message);
              else refresh();
            }}
          >
            <Trash2 className="size-3.5" />
          </Button>
        </div>

        {/* Row 2: frequency · date · badges */}
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs text-muted-foreground">
            {PAYMENT_FREQ_LABEL(c.payment_frequency)} · Next {formatDate(c.next_payment_date)}
          </span>
          {c.auto_protect_enabled && (
            <span className="inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[10px] font-medium bg-primary/10 text-primary">
              <ShieldCheck className="size-2.5" />
              Auto-protect
            </span>
          )}
          {isPaused && (
            <span className="inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium bg-muted text-muted-foreground">
              Paused
            </span>
          )}
        </div>

        {/* Row 3: account chips */}
        {accountChips.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {accountChips.map((chip) => (
              <span key={chip} className="rounded-md bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
                {chip}
              </span>
            ))}
          </div>
        )}

        {/* Row 4: progress bar — only when reserve account set */}
        {reserveAccount && amountMinor > 0 && (
          <div className="space-y-1 pt-0.5">
            <div className="h-1 w-full rounded-full bg-muted overflow-hidden">
              <div
                className={`h-full rounded-full transition-all ${isFullyProtected ? "bg-success" : "bg-primary"}`}
                style={{ width: `${progressPct}%` }}
              />
            </div>
            <div className="flex items-center justify-between">
              {isFullyProtected ? (
                <span className="text-[10px] text-success font-medium flex items-center gap-0.5">
                  <ShieldCheck className="size-3" /> Fully protected
                </span>
              ) : (
                <span className="text-[10px] text-muted-foreground">
                  ₹{minorUnitsToDisplay(toProtectMinor, CURRENCY)} to protect
                </span>
              )}
              <span className="text-[10px] text-muted-foreground">{progressPct}%</span>
            </div>
          </div>
        )}
      </div>
    );
  }

  const manageView = (
    <div className="space-y-3">
      {activeCommitments.length === 0 && pausedCommitments.length === 0 ? (
        <EmptyState
          icon={<LayoutList className="size-10 text-muted-foreground" />}
          title="No commitments yet"
          description="Add a commitment to track planned payments and protect money for them."
        />
      ) : (
        <>
          {activeCommitments.length > 0 && (
            <div className="space-y-2">
              <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-widest px-1">
                Active · {activeCommitments.length}
              </p>
              {activeCommitments
                .slice()
                .sort((a, b) => a.next_payment_date.localeCompare(b.next_payment_date))
                .map(renderManageCommitmentCard)}
            </div>
          )}
          {pausedCommitments.length > 0 && (
            <div className="space-y-2 pt-2">
              <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-widest px-1">
                Paused · {pausedCommitments.length}
              </p>
              {pausedCommitments.map(renderManageCommitmentCard)}
            </div>
          )}
        </>
      )}
    </div>
  );

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-foreground">Upcoming</h1>
          <p className="text-sm text-muted-foreground mt-0.5">What needs your attention next</p>
        </div>
        <div className="flex items-center gap-2">
          <Button size="touch" onClick={() => setCommitmentSheetOpen(true)}>
            <Plus className="size-4 mr-1" aria-hidden="true" />
            Add commitment
          </Button>
        </div>
      </div>

      {/* Upcoming | Manage sub-tabs */}
      <div className="flex gap-1 border-b border-border">
        <button
          onClick={() => setActiveView("upcoming")}
          className={[
            "px-3 py-2 text-sm font-medium transition-colors",
            activeView === "upcoming"
              ? "border-b-2 border-primary text-foreground"
              : "text-muted-foreground hover:text-foreground",
          ].join(" ")}
        >
          Upcoming
        </button>
        <button
          onClick={() => setActiveView("manage")}
          className={[
            "px-3 py-2 text-sm font-medium transition-colors",
            activeView === "manage"
              ? "border-b-2 border-primary text-foreground"
              : "text-muted-foreground hover:text-foreground",
          ].join(" ")}
        >
          Manage
          {commitments.filter((c) => !c.deleted_at && (c.status === "active" || c.status === "paused")).length > 0 && (
            <span className="ml-1.5 rounded-full bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
              {commitments.filter((c) => !c.deleted_at && (c.status === "active" || c.status === "paused")).length}
            </span>
          )}
        </button>
      </div>

      {activeView === "manage" && (
        <div className="pt-2">{manageView}</div>
      )}

      {activeView === "upcoming" && (
        <>
      {/* Month tabs */}
      <div
        className="flex gap-1 overflow-x-auto pb-1 scrollbar-none"
        role="tablist"
        aria-label="Select month"
      >
        {months.map((m) => {
          const count = countByMonth.get(m.key) ?? 0;
          const isSelected = m.key === selectedMonthKey;
          return (
            <button
              key={m.key}
              role="tab"
              aria-selected={isSelected}
              onClick={() => setSelectedMonthKey(m.key)}
              className={[
                "relative shrink-0 rounded-lg px-4 py-2 text-sm font-medium transition-colors",
                isSelected
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground",
              ].join(" ")}
            >
              {m.shortLabel}
              {count > 0 && (
                <span
                  className={[
                    "ml-1.5 rounded-full px-1.5 py-0.5 text-xs",
                    isSelected ? "bg-primary-foreground/20 text-primary-foreground" : "bg-muted text-muted-foreground",
                  ].join(" ")}
                >
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Month summary */}
      {selectedEvents.length > 0 && (monthSummary.paymentsDue > 0 || monthSummary.toProtect > 0 || monthSummary.preparationDue > 0) && (
        <div className="flex flex-wrap gap-4 rounded-xl border bg-muted/40 px-4 py-3 text-sm">
          {monthSummary.paymentsDue > 0 && (
            <div className="flex flex-col gap-0.5">
              <span className="text-xs text-muted-foreground">Payments due</span>
              <Money
                value={DomainMoney.fromMinorUnits(BigInt(monthSummary.paymentsDue), CURRENCY)}
                masked={masked}
                size="numeric"
                className="text-sm font-semibold"
              />
            </div>
          )}
          {monthSummary.preparationDue > 0 && (
            <div className="flex flex-col gap-0.5">
              <span className="text-xs text-muted-foreground">Prepare</span>
              <Money
                value={DomainMoney.fromMinorUnits(BigInt(monthSummary.preparationDue), CURRENCY)}
                masked={masked}
                size="numeric"
                className="text-sm font-semibold text-muted-foreground"
              />
            </div>
          )}
          {monthSummary.toProtect > 0 && (
            <div className="flex flex-col gap-0.5">
              <span className="text-xs text-muted-foreground">Still to protect</span>
              <Money
                value={DomainMoney.fromMinorUnits(BigInt(monthSummary.toProtect), CURRENCY)}
                masked={masked}
                size="numeric"
                className="text-sm font-semibold text-warning"
              />
            </div>
          )}
        </div>
      )}

      {!hasAnything ? (
        <EmptyState
          icon={<CalendarClock className="size-10 text-muted-foreground" />}
          title="Nothing upcoming"
          description="Add a planned commitment to track what is coming and protect money in Safe to Spend."
        />
      ) : selectedEvents.length === 0 && selectedBills.length === 0 ? (
        <div className="py-12 text-center">
          <p className="text-sm text-muted-foreground">Nothing due in {months.find((m) => m.key === selectedMonthKey)?.label ?? selectedMonthKey}.</p>
        </div>
      ) : (
        <div className="space-y-6">
          {dateGroups.map(([date, dateEvs]) => (
            <div key={date}>
              <p className="px-1 pb-2 text-sm font-semibold text-foreground">
                {formatDateHeading(date)}
              </p>
              <Card>
                <CardContent className="p-0">
                  {dateEvs.map(renderEvent)}
                </CardContent>
              </Card>
            </div>
          ))}
          {selectedBills.length > 0 && (
            <div>
              <p className="px-1 pb-2 text-sm font-semibold text-foreground">Bills</p>
              <Card>
                <CardContent className="px-2 py-1.5 space-y-0.5">
                  {selectedBills.map(renderBill)}
                </CardContent>
              </Card>
            </div>
          )}
        </div>
      )}

        </>
      )}

      {/* Sheets and dialogs — always mounted regardless of active view */}
      <CommitmentSheet
        open={commitmentSheetOpen}
        onOpenChange={setCommitmentSheetOpen}
        onSaved={() => { setCommitmentSheetOpen(false); refresh(); }}
        accounts={accounts}
        categories={categories}
      />

      {contributingGoal ? (
        <ContributeSheet
          key={`${contributingGoal.id}:${contributionAmountMinor}`}
          goal={contributingGoal}
          accounts={contributionEligibleAccounts}
          initialAmountMinor={contributionAmountMinor}
          scheduledOccurrence={contributingOccurrence ?? undefined}
          open
          onOpenChange={(open) => { if (!open) { setContributingGoal(null); setContributingOccurrence(null); } }}
          onContributed={() => { setContributingGoal(null); setContributingOccurrence(null); refresh(); }}
        />
      ) : null}

      <CommitmentSheet
        open={!!editingCommitment}
        key={editingCommitment?.id ?? "closed-edit-commitment"}
        onOpenChange={(v) => { if (!v) setEditingCommitment(null); }}
        onSaved={() => { setEditingCommitment(null); refresh(); }}
        accounts={accounts}
        categories={categories}
        existing={editingCommitment ?? undefined}
        initialMerchant={editingCommitment?.merchant_identity_id
          ? merchantById[editingCommitment.merchant_identity_id]
          : undefined}
      />

      {ccPayAccount && (
        <CreditCardPaymentDialog
          open={ccPayOpen}
          onOpenChange={(v) => { setCcPayOpen(v); if (!v) setCcPayAccount(null); }}
          creditCardAccount={ccPayAccount}
          accounts={accounts}
          outstandingMinor={ccPayOutstandingMinor}
          masked={masked}
          onPaid={refresh}
        />
      )}

      {payingBill && (
        <BillNowSheet
          prediction={payingBill}
          accounts={accounts}
          categories={categories}
          open={!!payingBill}
          onOpenChange={(v) => { if (!v) setPayingBill(null); }}
          onPaid={() => { setPayingBill(null); refresh(); }}
        />
      )}

      {editingBill && (
        <EditBillSheet
          bill={editingBill}
          categories={categories}
          open={!!editingBill}
          onOpenChange={(v) => { if (!v) setEditingBill(null); }}
          onUpdated={() => { setEditingBill(null); refresh(); }}
        />
      )}
    </div>
  );
}
