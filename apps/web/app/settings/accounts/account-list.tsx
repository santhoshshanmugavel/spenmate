"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Landmark, Wallet, TrendingUp, CreditCard } from "lucide-react";
import type {
  AccountRow,
  CreditCardPaymentSourceRow,
  CreditCardObligation,
  CreditCardStatementDraft,
  StatementTransaction,
  UnbilledCardActivity,
  CreditRelationship,
  CreditRelationshipAccounting,
} from "@spencare/domain-application";
import type { CardReserveDetail } from "@spencare/domain-infra";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { AccountCard, accountsNeedingIdDisambiguation } from "@/components/spencare/account-card";
import { EmptyState } from "@/components/spencare/empty-state";
import { AddAccountSheet } from "./add-account-sheet";
import { EditAccountSheet } from "./edit-account-sheet";
import { ArchiveAccountDialog } from "./archive-account-dialog";
import {
  AccountDetailsSheet,
  type AccountReserveBreakdown,
  type CreditCardBillingStatusView,
} from "./account-details-sheet";
import { CreditCardsSection } from "./credit-cards-section";

/**
 * Grid-of-cards layout per SP-234 ("Settings > Accounts (Main Grid)"),
 * grouped into type sections with headers — replaces an earlier pass's
 * grouped-<ListRow> layout, which was built before the screen specs were
 * consulted and doesn't match the source screen's actual anatomy
 * (component-inventory.md §6 "Account card" vs §8 "Transaction/list
 * row" are two distinct, non-interchangeable patterns).
 *
 * Column count below 1024px is INFERRED — SP-234 itself marks its own
 * responsive behavior "INFERRED (desktop grid only)"; no mobile/tablet
 * evidence exists for this screen. A single column at narrow widths and
 * two above `sm` is the least-risky reading, not a claimed observation.
 */
const NON_CC_SECTION_ORDER = ["bank", "cash", "investment"] as const;
type NonCCType = (typeof NON_CC_SECTION_ORDER)[number];

const SECTION_LABELS: Record<NonCCType, string> = {
  bank: "Banks",
  cash: "Cash",
  investment: "Investments",
};
const SECTION_ICONS: Record<NonCCType, React.ReactNode> = {
  bank: <Landmark className="size-4" aria-hidden="true" />,
  cash: <Wallet className="size-4" aria-hidden="true" />,
  investment: <TrendingUp className="size-4" aria-hidden="true" />,
};

export function AccountList({
  initialAccounts,
  masked,
  cardReservePerAccount = {},
  goalReservePerAccount = {},
  commitmentReservePerAccount = {},
  cardReserveDetails = [],
  paymentAccountNameByCardId = {},
  paymentSources = [],
  billingStatusByCardId = {},
  reserveBreakdownByAccount = {},
  statementHistoryByCardId,
  statementDraftsByCardId = {},
  onLoadStatementLines,
  onLoadUnbilledActivity,
  relationships = [],
  relationshipByCardId = {},
  accountingByRelationshipId = {},
}: {
  initialAccounts: AccountRow[];
  masked: boolean;
  cardReservePerAccount?: Record<string, number>;
  goalReservePerAccount?: Record<string, number>;
  commitmentReservePerAccount?: Record<string, number>;
  cardReserveDetails?: CardReserveDetail[];
  paymentAccountNameByCardId?: Record<string, string>;
  paymentSources?: CreditCardPaymentSourceRow[];
  billingStatusByCardId?: Record<string, CreditCardBillingStatusView>;
  reserveBreakdownByAccount?: Record<string, AccountReserveBreakdown>;
  statementHistoryByCardId?: Record<string, CreditCardObligation[]>;
  statementDraftsByCardId?: Record<string, CreditCardStatementDraft[]>;
  onLoadStatementLines?: (obligationId: string) => Promise<StatementTransaction[]>;
  onLoadUnbilledActivity?: (accountId: string) => Promise<UnbilledCardActivity | null>;
  relationships?: CreditRelationship[];
  relationshipByCardId?: Record<string, CreditRelationship>;
  accountingByRelationshipId?: Record<string, CreditRelationshipAccounting>;
}) {
  const router = useRouter();
  const accounts = initialAccounts;
  const [addOpen, setAddOpen] = useState(false);
  const [editing, setEditing] = useState<AccountRow | null>(null);
  const [archiving, setArchiving] = useState<AccountRow | null>(null);
  const [viewingDetails, setViewingDetails] = useState<AccountRow | null>(null);

  const nonCCSections = NON_CC_SECTION_ORDER.map((type) => ({
    type,
    accounts: accounts.filter((a) => a.type === type && !a.is_archived),
  })).filter((s) => s.accounts.length > 0);

  const creditCardAccounts = accounts.filter((a) => a.type === "credit_card" && !a.is_archived);

  const hasAnyAccounts = accounts.filter((a) => !a.is_archived).length > 0;

  function handleMutated() {
    router.refresh();
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold text-foreground">Accounts</h1>
        <Button size="touch" onClick={() => setAddOpen(true)}>
          + Add account
        </Button>
      </div>

      {!hasAnyAccounts ? (
        <Card>
          <CardContent className="p-0">
            <EmptyState
              title="No accounts yet"
              description="Add a bank, credit card, cash wallet, or investment to get started."
            />
          </CardContent>
        </Card>
      ) : null}

      {/* Non-CC account sections (Banks, Cash, Investments) */}
      {nonCCSections.map((section) => {
        // Collision detection is scoped per section (Banks/Cash/Investments),
        // matching how the grid actually groups cards -- a "Savings" bank
        // account and a "Savings" investment never render side by side, so
        // they don't need to disambiguate against each other either.
        const collisionIds = accountsNeedingIdDisambiguation(section.accounts);
        return (
          <div key={section.type} className="space-y-3">
            <div className="flex items-center gap-3">
              <h2 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground shrink-0">
                {SECTION_ICONS[section.type]}
                {SECTION_LABELS[section.type]}
              </h2>
              <div className="flex-1 h-px bg-border" />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {section.accounts.map((account) => (
                <AccountCard
                  key={account.id}
                  account={account}
                  masked={masked}
                  onEdit={() => setEditing(account)}
                  onDelete={() => setArchiving(account)}
                  onViewDetails={() => setViewingDetails(account)}
                  cardReserveMinor={cardReservePerAccount[account.id] ?? 0}
                  goalReserveMinor={goalReservePerAccount[account.id] ?? 0}
                  commitmentReserveMinor={commitmentReservePerAccount[account.id] ?? 0}
                  cardReserveDetails={cardReserveDetails.filter((d) => d.paymentAccountId === account.id)}
                  paymentAccountName={paymentAccountNameByCardId[account.id] ?? null}
                  billingStatus={billingStatusByCardId[account.id] ?? null}
                  hasNameCollision={collisionIds.has(account.id)}
                />
              ))}
            </div>
          </div>
        );
      })}

      {/* Credit Cards section — shared relationships + standalone cards */}
      {creditCardAccounts.length > 0 && (
        <CreditCardsSection
          accounts={creditCardAccounts}
          masked={masked}
          relationships={relationships}
          relationshipByCardId={relationshipByCardId}
          accountingByRelationshipId={accountingByRelationshipId}
          billingStatusByCardId={billingStatusByCardId}
          cardReservePerAccount={cardReservePerAccount}
          goalReservePerAccount={goalReservePerAccount}
          commitmentReservePerAccount={commitmentReservePerAccount}
          cardReserveDetails={cardReserveDetails}
          paymentAccountNameByCardId={paymentAccountNameByCardId}
          paymentSources={paymentSources}
          paymentSourceAccounts={accounts.filter((a) => (a.type === "bank" || a.type === "cash") && !a.is_archived)}
          onEdit={setEditing}
          onArchive={setArchiving}
          onAddAccount={() => setAddOpen(true)}
        />
      )}

      <AddAccountSheet
        open={addOpen}
        onOpenChange={setAddOpen}
        paymentSourceAccounts={accounts.filter((a) => (a.type === "bank" || a.type === "cash") && !a.is_archived)}
        onCreated={() => {
          setAddOpen(false);
          handleMutated();
        }}
      />

      {editing ? (
        <EditAccountSheet
          account={editing}
          open={!!editing}
          onOpenChange={(o) => {
            if (!o) setEditing(null);
          }}
          onSaved={() => {
            setEditing(null);
            handleMutated();
          }}
          bankAccounts={accounts.filter((a) => a.type === "bank" || a.type === "cash")}
          currentPaymentAccountId={
            editing.type === "credit_card"
              ? (paymentSources.find((ps) => ps.credit_card_account_id === editing.id)?.payment_account_id ?? null)
              : null
          }
        />
      ) : null}

      {archiving ? (
        <ArchiveAccountDialog
          account={archiving}
          open={!!archiving}
          onOpenChange={(o) => {
            if (!o) setArchiving(null);
          }}
          onArchived={() => {
            setArchiving(null);
            handleMutated();
          }}
        />
      ) : null}

      <AccountDetailsSheet
        account={viewingDetails}
        open={!!viewingDetails}
        onOpenChange={(o) => { if (!o) setViewingDetails(null); }}
        masked={masked}
        goalReserveMinor={viewingDetails ? (goalReservePerAccount[viewingDetails.id] ?? 0) : 0}
        commitmentReserveMinor={viewingDetails ? (commitmentReservePerAccount[viewingDetails.id] ?? 0) : 0}
        cardReserveMinor={viewingDetails ? (cardReservePerAccount[viewingDetails.id] ?? 0) : 0}
        cardReserveDetails={viewingDetails ? cardReserveDetails.filter((d) => d.paymentAccountId === viewingDetails.id) : []}
        billingStatus={viewingDetails ? (billingStatusByCardId[viewingDetails.id] ?? null) : null}
        allAccounts={accounts}
        onBillPaid={() => { setViewingDetails(null); handleMutated(); }}
        reserveBreakdown={viewingDetails ? reserveBreakdownByAccount[viewingDetails.id] : undefined}
        statementHistory={viewingDetails ? (statementHistoryByCardId?.[viewingDetails.id] ?? []) : undefined}
        statementDrafts={viewingDetails ? (statementDraftsByCardId[viewingDetails.id] ?? []) : undefined}
        onLoadStatementLines={onLoadStatementLines}
        onLoadUnbilledActivity={onLoadUnbilledActivity}
      />
    </div>
  );
}
