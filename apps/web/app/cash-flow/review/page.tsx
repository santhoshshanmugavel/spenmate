import { listAccounts, listCategories, listGmailCandidatesByStatus, getProfile, type AuthContext, getProfileForDisplay } from "@spencare/domain-application";
import { AppShell } from "@/components/spencare/app-shell";
import { NavigationRail } from "@/components/spencare/navigation-rail";
import { PRIMARY_NAV_ITEMS } from "@/lib/nav-items";
import { PrivacyModeToggle } from "@/components/spencare/privacy-mode-toggle";
import { NotificationBell } from "@/components/spencare/notification-bell";
import { CashFlowTabs } from "@/components/spencare/cash-flow-tabs";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";
import { GmailReviewList } from "./gmail-review-list";
import {
  toGmailReviewAccountOption,
  toGmailReviewCandidateView,
  toGmailReviewCategoryOption,
} from "./gmail-review-view";

export default async function GmailReviewPage() {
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

  const [pendingCandidates, accounts, categories, profile, displayProfile] = await Promise.all([
    listGmailCandidatesByStatus(ctx, "pending"),
    listAccounts(ctx),
    listCategories(ctx),
    getProfile(ctx),
    getProfileForDisplay(ctx).catch(() => null),
  ]);

  const navAvatarUrl: string | null =
    displayProfile?.avatarSignedUrl ??
    (user.user_metadata?.avatar_url as string | null ?? null);

  const masked = profile?.privacy_mode_enabled ?? false;
  // Redact at the server boundary so masked values never enter the RSC payload
  // or browser memory. Only UI-needed fields are serialized.
  const reviewCandidates = pendingCandidates.map((candidate) =>
    toGmailReviewCandidateView(candidate, masked),
  );
  const reviewAccounts = accounts.map(toGmailReviewAccountOption);
  const reviewCategories = categories.map(toGmailReviewCategoryOption);

  return (
    <AppShell
      rail={
        <NavigationRail
          items={PRIMARY_NAV_ITEMS}
          extraFooterSlot={
            <>
              <PrivacyModeToggle initialEnabled={profile?.privacy_mode_enabled ?? false} />
              <NotificationBell />
            </>
          }
          userProfile={{
            name: profile?.display_name ?? null,
            email: user.email ?? "",
            avatarUrl: navAvatarUrl,
          }}
        />
      }
    >
      <div className="mx-auto max-w-2xl">
        <CashFlowTabs active="review" pendingReviewCount={pendingCandidates.length} />
      </div>
      <div className="mx-auto max-w-2xl px-4 py-6">
        <div className="mb-4">
          <h1 className="text-lg font-semibold">Gmail Review</h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Transactions detected from your Gmail. Review each one before saving.
          </p>
        </div>
        <GmailReviewList
          candidates={reviewCandidates}
          accounts={reviewAccounts}
          categories={reviewCategories}
          masked={masked}
        />
      </div>
    </AppShell>
  );
}
