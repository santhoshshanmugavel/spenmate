import { type AuthContext } from "@spencare/domain-application";
import { listSmartSaveConfigs, getSmartSavePool } from "@spencare/domain-infra";
import { AppShell } from "@/components/spencare/app-shell";
import { NavigationRail } from "@/components/spencare/navigation-rail";
import { PRIMARY_NAV_ITEMS } from "@/lib/nav-items";
import { PrivacyModeToggle } from "@/components/spencare/privacy-mode-toggle";
import { NotificationBell } from "@/components/spencare/notification-bell";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";
import { getProfile, getProfileForDisplay } from "@spencare/domain-application";
import { SmartSaveTabs } from "../smart-save-tabs";
import { ReleaseSavings } from "./release-savings";

export default async function SmartSaveReleasePage() {
  const supabase = await createServerSupabaseClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;

  const ctx: AuthContext = {
    userId: user.id,
    email: user.email ?? "",
    supabase,
    serviceRoleSupabase: createServiceRoleSupabaseClient(),
  };

  const [configs, profile, displayProfile] = await Promise.all([
    listSmartSaveConfigs(supabase, user.id),
    getProfile(ctx),
    getProfileForDisplay(ctx).catch(() => null),
  ]);

  const pools = await Promise.all(
    configs.map((c) => getSmartSavePool(supabase, user.id, c.currency)),
  );

  const navAvatarUrl: string | null =
    displayProfile?.avatarSignedUrl ?? (user.user_metadata?.avatar_url as string | null ?? null);

  // Build currency views: confirmed = captured - released - reversed
  const currencyViews = configs.map((c, i) => {
    const pool = pools[i];
    const confirmed = pool
      ? Math.max(0, pool.total_captured_minor - pool.total_released_minor - pool.total_reversed_minor)
      : 0;
    return {
      currency: c.currency,
      confirmedMinor: confirmed,
      releasableMinor: confirmed,
      pendingCcMinor: pool?.total_pending_cc_minor ?? 0,
      totalReleasedMinor: pool?.total_released_minor ?? 0,
    };
  }).filter((cv) => cv.confirmedMinor > 0 || cv.pendingCcMinor > 0);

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
      <div className="mx-auto max-w-2xl py-8">
        <SmartSaveTabs />
        <ReleaseSavings
          currencyViews={currencyViews}
          masked={profile?.privacy_mode_enabled ?? false}
          isActivated={configs.length > 0}
        />
      </div>
    </AppShell>
  );
}
