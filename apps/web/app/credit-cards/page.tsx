import {
  getProfile,
  listAccounts,
  listCardPaymentSources,
  getCreditCardBillingStatus,
  materializeCreditCardStatements,
  batchListCardStatements,
  listCreditRelationships,
  getCreditRelationshipAccounting,
  getRelationshipForAccount,
  getProfileForDisplay,
  type AuthContext,
  type CreditCardObligation,
  type CreditRelationship,
  type CreditRelationshipAccounting,
} from "@spencare/domain-application";
import { AppShell } from "@/components/spencare/app-shell";
import { NavigationRail } from "@/components/spencare/navigation-rail";
import { PRIMARY_NAV_ITEMS } from "@/lib/nav-items";
import { PrivacyModeToggle } from "@/components/spencare/privacy-mode-toggle";
import { NotificationBell } from "@/components/spencare/notification-bell";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";
import { CreditCardsOverview } from "./credit-cards-overview";
import type { CreditCardBillingStatusView } from "@/app/settings/accounts/account-details-sheet";

export default async function CreditCardsPage() {
  const supabase = await createServerSupabaseClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;

  const ctx: AuthContext = {
    userId: user.id,
    email: user.email ?? "",
    supabase,
    serviceRoleSupabase: createServiceRoleSupabaseClient(),
  };

  const todayIso = new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);

  const [accounts, profile, paymentSources, relationships, displayProfile] = await Promise.all([
    listAccounts(ctx),
    getProfile(ctx),
    listCardPaymentSources(ctx),
    listCreditRelationships(ctx),
    getProfileForDisplay(ctx).catch(() => null),
  ]);

  const creditCardAccounts = accounts.filter((a) => a.type === "credit_card" && !a.is_archived);

  // Materialize closed cycles for all CC accounts in parallel.
  await Promise.all(creditCardAccounts.map((a) => materializeCreditCardStatements(ctx, a, todayIso)));

  // Billing status and relationship membership — run in parallel.
  const [billingStatusEntries, membershipEntries, statementsById] = await Promise.all([
    Promise.all(
      creditCardAccounts.map(async (a) => {
        const status = await getCreditCardBillingStatus(ctx, a, todayIso);
        return [a.id, status] as const;
      }),
    ),
    Promise.all(
      creditCardAccounts.map(async (a) => {
        const rel = await getRelationshipForAccount(ctx, a.id);
        return [a.id, rel] as const;
      }),
    ),
    batchListCardStatements(ctx, creditCardAccounts.map((a) => a.id)),
  ]);

  // Relationship accounting for each relationship.
  const accountingEntries = await Promise.all(
    relationships.map(async (r) => {
      const acc = await getCreditRelationshipAccounting(ctx, r.id);
      return [r.id, acc] as const;
    }),
  );

  const billingStatusByCardId: Record<string, CreditCardBillingStatusView> = {};
  for (const [id, status] of billingStatusEntries) {
    if (status) {
      billingStatusByCardId[id] = {
        statementBalanceMinor: status.statementBalanceMinor,
        paymentStatus: status.paymentStatus,
        obligationStatus: status.obligation.status,
        obligationId: status.obligation.id,
        statementDate: status.obligation.statementDate,
        periodStart: status.obligation.periodStart,
        periodEnd: status.obligation.periodEnd,
        dueDate: status.obligation.dueDate,
        paidMinor: status.obligation.paidMinor,
        remainingMinor: status.obligation.remainingMinor,
        openCycleBalanceMinor: status.openCycleBalanceMinor,
      };
    }
  }

  const relationshipByCardId: Record<string, CreditRelationship> = {};
  for (const [cardId, rel] of membershipEntries) {
    if (rel) relationshipByCardId[cardId] = rel;
  }

  const accountingByRelationshipId: Record<string, CreditRelationshipAccounting> = {};
  for (const [relId, acc] of accountingEntries) {
    if (acc) accountingByRelationshipId[relId] = acc;
  }

  const statementHistoryByCardId: Record<string, CreditCardObligation[]> = {};
  for (const [cardId, stmts] of Object.entries(statementsById)) {
    statementHistoryByCardId[cardId] = stmts;
  }

  const navAvatarUrl: string | null =
    displayProfile?.avatarSignedUrl ??
    (user.user_metadata?.avatar_url as string | null ?? null);

  return (
    <AppShell
      rail={
        <NavigationRail
          brand={<img src="/spencare-icon.svg" alt="Spencare" width={24} height={24} className="shrink-0" />}
          items={PRIMARY_NAV_ITEMS}
          extraFooterSlot={
            <>
              <PrivacyModeToggle initialEnabled={profile?.privacy_mode_enabled ?? false} />
              <NotificationBell />
            </>
          }
          userProfile={{ name: profile?.display_name ?? null, email: user.email ?? "", avatarUrl: navAvatarUrl }}
        />
      }
    >
      <div className="mx-auto max-w-4xl py-8 px-4 md:px-6">
        <CreditCardsOverview
          accounts={creditCardAccounts}
          billingStatusByCardId={billingStatusByCardId}
          relationshipByCardId={relationshipByCardId}
          relationships={relationships}
          accountingByRelationshipId={accountingByRelationshipId}
          statementHistoryByCardId={statementHistoryByCardId}
          paymentSources={paymentSources}
          masked={profile?.privacy_mode_enabled ?? false}
          currency={profile?.preferred_currency ?? "INR"}
        />
      </div>
    </AppShell>
  );
}
