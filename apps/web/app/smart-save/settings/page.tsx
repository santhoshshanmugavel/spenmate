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
import { SmartSaveSettings } from "./smart-save-settings";

export default async function SmartSaveSettingsPage() {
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
      <div className="mx-auto max-w-3xl py-8">
        <SmartSaveTabs />
        <SmartSaveSettings
          configs={configs}
          pools={pools}
          masked={profile?.privacy_mode_enabled ?? false}
          defaultCurrency={profile?.preferred_currency ?? "INR"}
        />
      </div>
    </AppShell>
  );
}
