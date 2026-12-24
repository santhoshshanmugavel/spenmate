import { listAccounts, getProfile, getProfileForDisplay } from "@spencare/domain-application";
import { listSmartSaveConfigs, getSmartSavePool, listSmartSaveSelectedAccounts } from "@spencare/domain-infra";
import type { AuthContext } from "@spencare/domain-application";
import { AppShell } from "@/components/spencare/app-shell";
import { NavigationRail } from "@/components/spencare/navigation-rail";
import { PRIMARY_NAV_ITEMS } from "@/lib/nav-items";
import { PrivacyModeToggle } from "@/components/spencare/privacy-mode-toggle";
import { NotificationBell } from "@/components/spencare/notification-bell";
import { SettingsShell } from "@/components/spencare/settings-nav";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";
import { SmartSaveConfigManager } from "./smart-save-config-manager";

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

  const [accounts, configs, profile, displayProfile] = await Promise.all([
    listAccounts(ctx),
    listSmartSaveConfigs(supabase, user.id),
    getProfile(ctx),
    getProfileForDisplay(ctx).catch(() => null),
  ]);

  // Phase 1: bank accounts only; listAccounts already excludes archived
  const eligibleAccounts = accounts.filter((a) => a.type === "bank");

  // Derive distinct currencies from eligible accounts
  const currencySet = new Set(eligibleAccounts.map((a) => a.currency));
  const currencies = Array.from(currencySet).sort();

  // Fetch pool state and selected accounts for each config
  const [pools, selectedAccountsPerConfig] = await Promise.all([
    Promise.all(configs.map((c) => getSmartSavePool(supabase, user.id, c.currency))),
    Promise.all(configs.map((c) => listSmartSaveSelectedAccounts(supabase, user.id, c.id))),
  ]);

  const configByCurrency = new Map(configs.map((c, i) => [
    c.currency,
    {
      config: c,
      pool: pools[i],
      selectedAccountIds: (selectedAccountsPerConfig[i] ?? []).map((r) => r.account_id),
    },
  ]));

  // Build currency sections: for each eligible currency, include accounts + existing config
  const currencySections = currencies.map((currency) => ({
    currency,
    accounts: eligibleAccounts.filter((a) => a.currency === currency),
    ...(configByCurrency.get(currency) ?? { config: null, pool: null, selectedAccountIds: [] }),
  }));

  const navAvatarUrl: string | null =
    displayProfile?.avatarSignedUrl ?? (user.user_metadata?.avatar_url as string | null ?? null);

  return (
    <AppShell
      rail={
        <NavigationRail
          brand={<img src="/spencare-icon.svg" alt="Spenmate" width={24} height={24} className="shrink-0" />}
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
      <SettingsShell active="smart-save">
        <SmartSaveConfigManager currencySections={currencySections} />
      </SettingsShell>
    </AppShell>
  );
}
