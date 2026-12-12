import { getProfile, listAccounts, listCategories, searchTransactions, listTransactionItemSummaries, type AuthContext, getProfileForDisplay, listCaptureCandidatesQuery,
} from "@spencare/domain-application";
import { hasCapability } from "@spencare/domain-core";
import { listSmartSaveAllocationsByTransactionIds } from "@spencare/domain-infra";
import { buildMerchantById } from "@/lib/merchant-display";
import { AppShell } from "@/components/spencare/app-shell";
import { NavigationRail } from "@/components/spencare/navigation-rail";
import { PRIMARY_NAV_ITEMS } from "@/lib/nav-items";
import { PrivacyModeToggle } from "@/components/spencare/privacy-mode-toggle";
import { NotificationBell } from "@/components/spencare/notification-bell";
import { CashFlowTabs } from "@/components/spencare/cash-flow-tabs";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";
import { TransactionList } from "./transaction-list";
import { CaptureCandidatesSection } from "./capture-candidates-section";

/**
 * Route matches SP-089/090's OBSERVED `/cash-flow/transactions`. This page
 * renders only the transaction-list slice (SP-081's row anatomy) -- the
 * surrounding Cash Flow page chrome (donut, spend-limits panel, month
 * stepper, AI insight banner, the SP-081-vs-SP-089/090 toolbar question)
 * is step-12 Cash Flow per design-decision-gate.md §I, out of Phase 8's
 * scope. "Cash Flow" is one of NavigationRail's own documented 4
 * destinations (component-inventory.md §18) -- wiring it here is
 * completing an already-specified nav item, not inventing one.
 */
export default async function TransactionsPage() {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  const ctx: AuthContext = {
    userId: user.id,
    email: user.email ?? "",
    supabase,
    serviceRoleSupabase: createServiceRoleSupabaseClient(),
  };
  // Initial SSR load uses the canonical paginated search (not the full
  // listTransactions dump) so a user with thousands of transactions
  // never ships the entire history over the wire on first paint. The
  // search function is the same one the toolbar hits later for text
  // queries and filters, so the first page and every subsequent page
  // come from one consistent server-side implementation.
  const [initialPage, accounts, categories, profile, captureCandidates, displayProfile] = await Promise.all([
    searchTransactions(ctx, {}),
    listAccounts(ctx),
    listCategories(ctx),
    getProfile(ctx),
    listCaptureCandidatesQuery(ctx, "pending").catch(() => []),
    getProfileForDisplay(ctx).catch(() => null),
  ]);
  const [ssAllocations, initialMerchantById] = await Promise.all([
    listSmartSaveAllocationsByTransactionIds(
      supabase, user.id,
      initialPage.transactions.filter((t) => t.type === "expense").map((t) => t.id),
    ).catch(() => []),
    buildMerchantById(supabase, ctx.serviceRoleSupabase, user.id, initialPage.transactions).catch(() => ({})),
  ]);
  const itemSummaries = await listTransactionItemSummaries(ctx, initialPage.transactions.map((t) => t.id)).catch(() => []);

  // Build a lookup of transactionId → status for the initial page rows
  const smartSaveAllocationMap = new Map(
    ssAllocations
      .filter((a) => a.status === "confirmed" || a.status === "pending_cc")
      .map((a) => [a.source_transaction_id, a.status as "confirmed" | "pending_cc"]),
  );
  // Phase 28: any account that can participate in SOME transaction/transfer
  // role (Bank/Cash/Credit Card) -- the kind-specific narrowing (Expense
  // vs. Income vs. Transfer From/To) happens inside AddTransactionSheet/
  // EditTransactionSheet via the same shared capability model. Investment
  // is excluded entirely: it is not a normal-transaction account.
  const spendEligibleAccounts = accounts.filter(
    (a) =>
      hasCapability(a.type, "expenseSource") ||
      hasCapability(a.type, "incomeTarget") ||
      hasCapability(a.type, "transferSource") ||
      hasCapability(a.type, "transferDestination"),
  );


  const navAvatarUrl: string | null = displayProfile?.avatarSignedUrl ?? (user.user_metadata?.avatar_url as string | null ?? null);
  return (
    <AppShell
      rail={
        <NavigationRail
          brand={<img src="/spencare-icon.svg" alt="Spencare" width={24} height={24} className="shrink-0" />}
          items={PRIMARY_NAV_ITEMS}
          extraFooterSlot={<><PrivacyModeToggle initialEnabled={profile?.privacy_mode_enabled ?? false} /><NotificationBell /></>}
          userProfile={{ name: profile?.display_name ?? null, email: user.email ?? "", avatarUrl: navAvatarUrl }}
        />
      }
    >
      <div className="mx-auto max-w-2xl">
        <CashFlowTabs active="transactions" />
      </div>
      <div className="mx-auto max-w-2xl py-8">
        {captureCandidates.length > 0 && (
          <CaptureCandidatesSection
            candidates={captureCandidates}
            accounts={spendEligibleAccounts}
            categories={categories}
            masked={profile?.privacy_mode_enabled ?? false}
          />
        )}
        <TransactionList
          initialTransactions={initialPage.transactions}
          initialNextCursor={initialPage.nextCursor}
          accounts={spendEligibleAccounts}
          allAccounts={accounts}
          categories={categories}
          masked={profile?.privacy_mode_enabled ?? false}
          smartSaveAllocationMap={smartSaveAllocationMap}
          initialMerchantById={initialMerchantById}
          initialItemSummaryById={Object.fromEntries(itemSummaries.map((s) => [
            s.transaction_id,
            { itemCount: s.item_count, categoryIds: s.category_ids },
          ]))}
        />
      </div>
    </AppShell>
  );
}
