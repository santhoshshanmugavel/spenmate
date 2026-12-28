"use client";

import { MoreHorizontal, Landmark, Banknote, CreditCard, TrendingUp, AlertTriangle } from "lucide-react";
import {
  Money as DomainMoney,
  deriveCreditCardCardStatus,
  formatAccountDisplayName,
  formatAccountDisplayNameAriaLabel,
  type CreditCardCardStatus,
  CARD_NETWORK_META,
} from "@spencare/domain-core";
import type { AccountRow } from "@spencare/domain-application";
import type { CreditCardBillingStatusView } from "@/app/settings/accounts/account-details-sheet";
import type { CardReserveDetail } from "@spencare/domain-infra";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Progress, type ProgressTone } from "@/components/ui/progress";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Money } from "@/components/spencare/money";

/**
 * <AccountCard> — component-inventory.md §6 "Account card," evidenced by
 * SP-234 (grid tile anatomy per type) / SP-237 (masked state) / SP-238,
 * SP-239 (Actions menu). This is a distinct primitive from <ListRow>
 * (§8 "Transaction / list row") -- the two were conflated in an earlier
 * pass of this phase before the screen specs were consulted; ListRow's
 * anatomy (icon → two-line stack → category → account → amount) doesn't
 * match what the Accounts grid actually shows.
 *
 * Deliberately NOT built into this card (source-evidenced but out of
 * Phase 7's scope, since each depends on a later phase):
 * - bank goal-allocation split bar (needs Goals engine)
 * - "Add money" / "View reserved goals" / "Self transfer" / "Pay Now"
 *   menu items (need the Transactions engine)
 * - hover chevron → AI insight drawer (SP-240, Spensa is out of scope)
 * Also not built (evidenced in Add-account screens, but the column
 * doesn't exist in database-architecture.md's accounts table and isn't
 * marked resolved in visual-conflicts.md): bank subtype badge, credit
 * card statement/due-date row (billing_date_day / payment_due_days),
 * investment sub-type (CF-D19, explicitly "decision required").
 */

const CREDIT_UTILIZATION_THRESHOLDS = { warning: 70, danger: 90 } as const;

function hasAccountIdentity(account: AccountRow): boolean {
  return Boolean(account.institution?.trim()) || Boolean(account.last4?.trim());
}

/**
 * Account ids that need the id-based disambiguation fallback below: accounts
 * sharing their exact `name` with another account in the same rendered list,
 * where neither has an institution nor a last4 -- formatAccountDisplayName
 * would render both as the identical bare name with zero way to tell them
 * apart. Accounts with an institution or last4 are never flagged, even if
 * their name collides, since formatAccountDisplayName can still show a last4
 * suffix for them (or they're simply out of this narrow fix's scope).
 * Callers that render a single AccountCard outside a list, or that can't
 * cheaply assemble the sibling list, may omit this and pass nothing --
 * AccountCard defaults to not showing the fallback rather than guessing.
 */
export function accountsNeedingIdDisambiguation(accounts: AccountRow[]): Set<string> {
  const counts = new Map<string, number>();
  for (const a of accounts) {
    if (hasAccountIdentity(a)) continue;
    counts.set(a.name, (counts.get(a.name) ?? 0) + 1);
  }
  const ids = new Set<string>();
  for (const a of accounts) {
    if (!hasAccountIdentity(a) && (counts.get(a.name) ?? 0) > 1) ids.add(a.id);
  }
  return ids;
}

function typeIcon(type: AccountRow["type"]) {
  const base = "flex size-10 items-center justify-center rounded-xl";
  if (type === "credit_card")
    return <div className={`${base} bg-expense-subtle`}><CreditCard className="size-5 text-expense" aria-hidden="true" /></div>;
  if (type === "investment")
    return <div className={`${base} bg-income-subtle`}><TrendingUp className="size-5 text-income" aria-hidden="true" /></div>;
  if (type === "cash")
    return <div className={`${base} bg-transfer-subtle`}><Banknote className="size-5 text-transfer" aria-hidden="true" /></div>;
  return <div className={`${base} bg-primary/10`}><Landmark className="size-5 text-primary" aria-hidden="true" /></div>;
}

const TYPE_LABELS: Record<AccountRow["type"], string> = {
  bank: "Bank",
  cash: "Cash",
  credit_card: "Credit card",
  investment: "Investment",
  epfo: "EPFO",
};

function utilizationTone(percent: number): ProgressTone {
  const tone: ProgressTone =
    percent >= CREDIT_UTILIZATION_THRESHOLDS.danger
      ? "danger"
      : percent >= CREDIT_UTILIZATION_THRESHOLDS.warning
        ? "warning"
        : "success";
  return tone;
}

function actionLabels(type: AccountRow["type"]): { edit: string; delete: string } {
  if (type === "credit_card") return { edit: "Edit credit card", delete: "Delete credit card" };
  return { edit: "Edit account", delete: "Delete account" };
}

export function AccountCard({
  account,
  masked,
  onEdit,
  onDelete,
  onViewDetails,
  cardReserveMinor = 0,
  goalReserveMinor = 0,
  commitmentReserveMinor = 0,
  cardReserveDetails = [],
  paymentAccountName = null,
  billingStatus = null,
  hasNameCollision = false,
}: {
  account: AccountRow;
  masked: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onViewDetails?: () => void;
  /** Reserved for credit-card payments from this account (0 when no payment source configured). */
  cardReserveMinor?: number;
  /** Reserved for goals funded from this account. */
  goalReserveMinor?: number;
  /** Reserved for planned commitments funded from this account. */
  commitmentReserveMinor?: number;
  /** Per-card breakdown for bank/cash accounts (which cards contribute to the reserve). */
  cardReserveDetails?: CardReserveDetail[];
  /** For credit card accounts: the name of the bank account that pays this card. Null when not configured. */
  paymentAccountName?: string | null;
  /** For credit card accounts: the server-fetched billing status used to render the bill status row (paid / overdue / upcoming). Null means no bill info yet; the row stays silent rather than fabricating a status. */
  billingStatus?: CreditCardBillingStatusView | null;
  /**
   * True when another account rendered alongside this one shares this
   * account's exact name, as computed by `accountsNeedingIdDisambiguation`
   * over the full sibling list. Only takes effect when this account also has
   * no institution and no last4 (the case formatAccountDisplayName can't
   * otherwise disambiguate). Defaults to false so callers that render a
   * single card, or that don't have the sibling list handy, get unchanged
   * output rather than a guessed fallback.
   */
  hasNameCollision?: boolean;
}) {
  const labels = actionLabels(account.type);
  const displayName = formatAccountDisplayName(account);
  const needsIdDisambiguation = hasNameCollision && !hasAccountIdentity(account);
  // Used for aria-labels OTHER than the primary name below: adds the id
  // suffix when a collision needs it, but otherwise stays byte-identical to
  // `displayName` (no digit-spacing) -- those aria-labels predate this fix
  // and callers/tests already depend on their exact un-spaced wording.
  const idAwareLabel = needsIdDisambiguation ? `${account.name}, ID ending ${account.id.slice(-4)}` : displayName;
  // Used only for the primary name's own aria-label: same id-suffix rule,
  // but also space-separates last4 so a screen reader spells it out digit by
  // digit instead of reading it as one cardinal number.
  const primaryNameAriaLabel = needsIdDisambiguation ? idAwareLabel : formatAccountDisplayNameAriaLabel(account);

  return (
    <Card className="gap-0 p-0 overflow-hidden">
      <div className="flex items-start gap-3 p-4 pb-3">
        {typeIcon(account.type)}
        <div className="min-w-0 flex-1 pt-0.5">
          <p className="truncate font-semibold text-foreground text-sm leading-tight" aria-label={primaryNameAriaLabel}>
            {displayName}
            {needsIdDisambiguation ? (
              <span className="font-normal text-muted-foreground"> (ID ending {account.id.slice(-4)})</span>
            ) : null}
          </p>
          <p className="text-xs text-muted-foreground mt-0.5">
            {TYPE_LABELS[account.type]}
            {account.type === "credit_card" && account.card_network && account.card_network !== "other" ? (
              <span className="ml-1.5 inline-flex items-center rounded-sm bg-muted px-1 py-0.5 text-[10px] font-medium text-muted-foreground leading-none">
                {CARD_NETWORK_META[account.card_network as keyof typeof CARD_NETWORK_META]?.shortLabel ?? account.card_network}
              </span>
            ) : null}
          </p>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={`Actions for ${idAwareLabel}`}
              className="shrink-0 -mt-1 -mr-1"
              data-size="touch"
            >
              <MoreHorizontal className="size-4" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {onViewDetails && (
              <DropdownMenuItem onSelect={onViewDetails}>View details</DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={onEdit}>{labels.edit}</DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onSelect={onDelete}>
              {labels.delete}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className="border-t border-border/60 px-4 pb-4 pt-3">
        <AccountCardBody
          account={account}
          masked={masked}
          cardReserveMinor={cardReserveMinor}
          goalReserveMinor={goalReserveMinor}
          commitmentReserveMinor={commitmentReserveMinor}
          cardReserveDetails={cardReserveDetails}
          paymentAccountName={paymentAccountName}
          billingStatus={billingStatus}
          idAwareLabel={idAwareLabel}
        />
      </div>
    </Card>
  );
}

function todayIsoLocal(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * One-line bill status row for the Accounts card. Delegates every
 * display decision to the pure `deriveCreditCardCardStatus` so this
 * component (Accounts), the account-details sheet, and Upcoming all
 * read the SAME status. The row consumes the server-fetched
 * `billingStatus` (which already runs the canonical
 * `deriveCreditCardPaymentStatus`) rather than re-deriving status
 * from calendar math.
 *
 * The pre-fix row did pure date math on the simulated most-recent-
 * closed cycle with zero awareness of whether a bill actually existed
 * or had been paid, which blurted "Bill overdue by Xd" for any card
 * with a past-dated preparation cycle regardless of whether the user
 * actually owed anything. The whole class of bug lives in that one
 * ignored distinction between "obligation exists and is overdue" vs
 * "no obligation at all."
 */
function CreditCardBillingRow({
  account,
  billingStatus,
}: {
  account: AccountRow;
  billingStatus: CreditCardBillingStatusView | null | undefined;
}) {
  // Only render for cards that have a bill due day configured. The
  // row is informational; a card without a configured cycle gets no
  // row rather than a "No bill configured" line that would clutter
  // every freshly added card.
  if (account.payment_due_day == null) return null;

  const billing: Parameters<typeof deriveCreditCardCardStatus>[0]["billing"] = billingStatus
    ? {
        paymentStatus: billingStatus.paymentStatus,
        dueDate: billingStatus.dueDate ?? null,
        statementBalanceMinor: billingStatus.statementBalanceMinor,
        paidMinor: billingStatus.paidMinor ?? 0,
        remainingMinor: billingStatus.remainingMinor ?? billingStatus.statementBalanceMinor,
        obligationStatus: billingStatus.obligationStatus,
        nextBillDueDate: billingStatus.nextBillDueDate ?? null,
        openCycleBalanceMinor: billingStatus.openCycleBalanceMinor ?? 0,
      }
    : null;

  const status = deriveCreditCardCardStatus({ todayIso: todayIsoLocal(), billing });

  // An unconfigured status comes back only when billing was null, which
  // we already filtered above; keep the fallback silent rather than
  // showing stray copy.
  if (status.kind === "unconfigured") return null;

  return (
    <p className={`mt-2 text-xs ${toneClassForStatus(status)}`}>{status.text}</p>
  );
}

function toneClassForStatus(status: CreditCardCardStatus): string {
  switch (status.tone) {
    case "danger":
      return "text-destructive font-medium";
    case "warning":
      return "text-warning font-medium";
    case "success":
      return "text-success font-medium";
    case "info":
      return "text-foreground";
    case "neutral":
    default:
      return "text-muted-foreground";
  }
}

function AccountCardBody({
  account,
  masked,
  cardReserveMinor,
  goalReserveMinor,
  commitmentReserveMinor,
  cardReserveDetails,
  paymentAccountName,
  billingStatus,
  idAwareLabel,
}: {
  account: AccountRow;
  masked: boolean;
  cardReserveMinor: number;
  goalReserveMinor: number;
  commitmentReserveMinor: number;
  cardReserveDetails: CardReserveDetail[];
  paymentAccountName: string | null;
  billingStatus: CreditCardBillingStatusView | null | undefined;
  /** `AccountCard`'s id-suffix-aware identity string (see there); used for the Money aria-labels below instead of re-deriving the plain formatted name. */
  idAwareLabel: string;
}) {
  if (account.type === "credit_card") {
    const limit = account.credit_limit_minor ?? 0;
    const used = account.card_debt_minor;
    const availableMinor = account.available_credit_minor;
    const percent = account.utilization_percent;
    const issuerCreditMinor = account.issuer_credit_balance_minor ?? 0;
    const cashAdvanceMinor = account.cash_advance_pool_minor ?? 0;
    if (used === undefined || availableMinor === undefined || percent === undefined) {
      return <p className="text-xs text-muted-foreground">Credit details unavailable</p>;
    }
    const available = DomainMoney.fromMinorUnits(BigInt(availableMinor), account.currency as never);
    const usedMoney = DomainMoney.fromMinorUnits(BigInt(used), account.currency as never);
    const limitMoney = DomainMoney.fromMinorUnits(BigInt(limit), account.currency as never);
    const tone = utilizationTone(percent);
    return (
      <div>
        <Money
          value={available}
          masked={masked}
          size="numeric"
          aria-label={`Credit limit available for ${idAwareLabel}`}
        />
        <p className="text-xs text-muted-foreground">Credit limit available</p>
        <Progress value={percent} tone={tone} className="mt-3" aria-label="Credit utilization" />
        <p className="mt-1 text-xs text-muted-foreground">
          <Money value={usedMoney} masked={masked} size="body" className="inline" /> used ·{" "}
          <Money value={limitMoney} masked={masked} size="body" className="inline" /> total limit
        </p>
        {issuerCreditMinor > 0 || cashAdvanceMinor > 0 ? (
          <p className="mt-1 text-xs text-muted-foreground">
            {issuerCreditMinor > 0 ? (
              <>Issuer credit <Money value={DomainMoney.fromMinorUnits(BigInt(issuerCreditMinor), account.currency as never)} masked={masked} size="body" className="inline" /></>
            ) : null}
            {issuerCreditMinor > 0 && cashAdvanceMinor > 0 ? " · " : null}
            {cashAdvanceMinor > 0 ? (
              <>Cash advance <Money value={DomainMoney.fromMinorUnits(BigInt(cashAdvanceMinor), account.currency as never)} masked={masked} size="body" className="inline" /></>
            ) : null}
          </p>
        ) : null}
        {paymentAccountName ? (
          <p className="mt-2 text-xs text-muted-foreground">
            Paid from <span className="font-medium text-foreground">{paymentAccountName}</span>
          </p>
        ) : used > 0 ? (
          <p className="mt-2 text-xs text-warning">
            No payment account set. Configure one to reserve this balance from your bank.
          </p>
        ) : null}
        <CreditCardBillingRow account={account} billingStatus={billingStatus} />
      </div>
    );
  }

  if (account.type === "investment") {
    const value = DomainMoney.fromMinorUnits(BigInt(account.market_value_minor ?? 0), account.currency as never);
    return (
      <div>
        <Money value={value} masked={masked} size="numeric" aria-label={`Total invested in ${idAwareLabel}`} />
        <p className="text-xs text-muted-foreground">Total invested</p>
      </div>
    );
  }

  const balance = account.balance_minor;
  const reservedTotal = goalReserveMinor + cardReserveMinor + commitmentReserveMinor;
  const availableRaw = balance - reservedTotal;
  const isOverReserved = availableRaw < 0;
  const available = Math.max(0, availableRaw);
  const value = DomainMoney.fromMinorUnits(BigInt(balance), account.currency as never);

  const hasAllocation = balance > 0 && reservedTotal > 0;
  const goalPct = hasAllocation ? Math.min(100, Math.round((goalReserveMinor / balance) * 100)) : 0;
  const commitmentPct = hasAllocation ? Math.min(100 - goalPct, Math.round((commitmentReserveMinor / balance) * 100)) : 0;
  const cardPct = hasAllocation ? Math.min(100 - goalPct - commitmentPct, Math.round((cardReserveMinor / balance) * 100)) : 0;
  const availPct = 100 - goalPct - commitmentPct - cardPct;

  return (
    <div>
      <Money value={value} masked={masked} size="numeric" tone="auto" aria-label={`Balance for ${idAwareLabel}`} />
      <p className="text-xs text-muted-foreground">Total balance</p>
      {hasAllocation ? (
        <div className="mt-3 space-y-1.5">
          <div className="flex h-2 w-full overflow-hidden rounded-full bg-muted">
            <div className="bg-primary/70 transition-all" style={{ width: `${availPct}%` }} title="Available" />
            <div className="bg-warning transition-all" style={{ width: `${goalPct}%` }} title="Goals" />
            <div className="bg-primary transition-all" style={{ width: `${commitmentPct}%` }} title="Commitments" />
            <div className="bg-expense transition-all" style={{ width: `${cardPct}%` }} title="Card payments" />
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] text-muted-foreground">
            <span className="flex items-center gap-1">
              <span className="inline-block size-1.5 rounded-full bg-primary/70" />
              <Money
                value={DomainMoney.fromMinorUnits(BigInt(available), account.currency as never)}
                masked={masked}
                size="body"
                className="inline"
              />
              {" available"}
            </span>
            {goalReserveMinor > 0 ? (
              <span className="flex items-center gap-1">
                <span className="inline-block size-1.5 rounded-full bg-warning" />
                <Money
                  value={DomainMoney.fromMinorUnits(BigInt(goalReserveMinor), account.currency as never)}
                  masked={masked}
                  size="body"
                  className="inline"
                />
                {" goals"}
              </span>
            ) : null}
            {commitmentReserveMinor > 0 ? (
              <span className="flex items-center gap-1">
                <span className="inline-block size-1.5 rounded-full bg-primary" />
                <Money
                  value={DomainMoney.fromMinorUnits(BigInt(commitmentReserveMinor), account.currency as never)}
                  masked={masked}
                  size="body"
                  className="inline"
                />
                {" commitments"}
              </span>
            ) : null}
            {cardReserveMinor > 0 ? (
              <span className="flex items-center gap-1">
                <span className="inline-block size-1.5 rounded-full bg-expense" />
                <Money
                  value={DomainMoney.fromMinorUnits(BigInt(cardReserveMinor), account.currency as never)}
                  masked={masked}
                  size="body"
                  className="inline"
                />
                {" card payments"}
              </span>
            ) : null}
          </div>
          {cardReserveDetails.length > 0 ? (
            <div className="mt-1 space-y-0.5">
              {cardReserveDetails.map((detail) => (
                <div key={detail.creditCardAccountId} className="flex items-center justify-between text-[10px] text-muted-foreground pl-2.5">
                  <span className="truncate">{detail.creditCardName}</span>
                  <Money
                    value={DomainMoney.fromMinorUnits(BigInt(detail.reservedMinor), account.currency as never)}
                    masked={masked}
                    size="body"
                    className="inline shrink-0 ml-2"
                  />
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      {isOverReserved ? (
        <div className="mt-2 flex items-start gap-1.5 rounded-md bg-warning/10 px-2.5 py-2 text-xs text-warning">
          <AlertTriangle className="size-3.5 shrink-0 mt-0.5" aria-hidden="true" />
          <span>
            Your allocations exceed this account&apos;s balance by{" "}
            {masked ? "***" : new Intl.NumberFormat("en-IN", { style: "currency", currency: account.currency ?? "INR", maximumFractionDigits: 0 }).format(Math.abs(availableRaw) / 100)}.{" "}
            Review your Goal allocations or update your account balance.
          </span>
        </div>
      ) : null}
    </div>
  );
}
