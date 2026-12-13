import { notFound } from "next/navigation";
import {
  listAccounts,
  getProfile,
  getCreditCardBillingStatus,
  materializeCreditCardStatements,
  listCardStatements,
  listCreditCardStatementDrafts,
  getRelationshipForAccount,
  getCreditRelationshipAccounting,
  listCreditRelationships,
  getProfileForDisplay,
  type AuthContext,
  type CreditCardObligation,
} from "@spencare/domain-application";
import { AppShell } from "@/components/spencare/app-shell";
import { NavigationRail } from "@/components/spencare/navigation-rail";
import { PRIMARY_NAV_ITEMS } from "@/lib/nav-items";
import { PrivacyModeToggle } from "@/components/spencare/privacy-mode-toggle";
import { NotificationBell } from "@/components/spencare/notification-bell";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";
import { CardDetail } from "./card-detail";
import type { CreditCardBillingStatusView } from "@/app/settings/accounts/account-details-sheet";

export default async function CardDetailPage({
  params,
}: {
  params: Promise<{ accountId: string }>;
}) {
  const { accountId } = await params;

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

  const [accounts, profile, displayProfile] = await Promise.all([
    listAccounts(ctx),
    getProfile(ctx),
    getProfileForDisplay(ctx).catch(() => null),
  ]);

  const account = accounts.find((a) => a.id === accountId && a.type === "credit_card");
  if (!account) notFound();

  // Materialize closed cycles for this card.
  await materializeCreditCardStatements(ctx, account, todayIso);

  const [billingStatus, statements, drafts, relationship] = await Promise.all([
    getCreditCardBillingStatus(ctx, account, todayIso),
    listCardStatements(ctx, accountId),
    listCreditCardStatementDrafts(ctx, accountId),
    getRelationshipForAccount(ctx, accountId),
  ]);

  const accounting = relationship
    ? await getCreditRelationshipAccounting(ctx, relationship.id)
    : null;

  const billingStatusView: CreditCardBillingStatusView | null = billingStatus
    ? {
        statementBalanceMinor: billingStatus.statementBalanceMinor,
        paymentStatus: billingStatus.paymentStatus,
        obligationStatus: billingStatus.obligation.status,
        obligationId: billingStatus.obligation.id,
        statementDate: billingStatus.obligation.statementDate,
        periodStart: billingStatus.obligation.periodStart,
        periodEnd: billingStatus.obligation.periodEnd,
        dueDate: billingStatus.obligation.dueDate,
        paidMinor: billingStatus.obligation.paidMinor,
        remainingMinor: billingStatus.obligation.remainingMinor,
        openCycleBalanceMinor: billingStatus.openCycleBalanceMinor,
      }
    : null;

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
      <div className="mx-auto max-w-3xl py-8 px-4 md:px-6">
        <CardDetail
          account={account}
          allAccounts={accounts}
          billingStatus={billingStatusView}
          obligation={billingStatus?.obligation ?? null}
          statements={statements}
          drafts={drafts}
          relationship={relationship}
          accounting={accounting}
          masked={profile?.privacy_mode_enabled ?? false}
          currency={profile?.preferred_currency ?? "INR"}
          todayIso={todayIso}
        />
      </div>
    </AppShell>
  );
}
