import { getProfile, getGmailConnection, type AuthContext, getProfileForDisplay } from "@spencare/domain-application";
import { AppShell } from "@/components/spencare/app-shell";
import { NavigationRail } from "@/components/spencare/navigation-rail";
import { PRIMARY_NAV_ITEMS } from "@/lib/nav-items";
import { PrivacyModeToggle } from "@/components/spencare/privacy-mode-toggle";
import { NotificationBell } from "@/components/spencare/notification-bell";
import { SettingsShell } from "@/components/spencare/settings-nav";
import { Card, CardContent } from "@/components/ui/card";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";
import { GmailManager } from "./gmail-manager";

/**
 * `/settings/integrations` — third-party connection lifecycle management.
 *
 * Phase 1A: Gmail read-only OAuth connection only.
 * Pattern follows `/settings/mcp` and `/settings/ai`.
 */
export default async function IntegrationsSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ gmailConnected?: string; gmailError?: string }>;
}) {
  const params = await searchParams;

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

  const [profile, gmailConnection, displayProfile] = await Promise.all([
    getProfile(ctx),
    getGmailConnection(ctx.supabase, ctx.userId),
    getProfileForDisplay(ctx).catch(() => null),
  ]);

  const navAvatarUrl: string | null =
    displayProfile?.avatarSignedUrl ?? (user.user_metadata?.avatar_url as string | null ?? null);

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
          userProfile={{ name: profile?.display_name ?? null, email: user.email ?? "", avatarUrl: navAvatarUrl }}
        />
      }
    >
      <SettingsShell active="integrations">
        <h1 className="text-2xl font-semibold text-foreground">Integrations</h1>
        <p className="text-sm text-muted-foreground">
          Manage optional connections and the access you have granted them.
        </p>

        <Card>
          <CardContent className="pt-6">
            <GmailManager
              initialConnection={gmailConnection}
              justConnected={params.gmailConnected === "1"}
              connectError={params.gmailError ?? null}
              gmailConnectEnabled={
                process.env.VERCEL_ENV !== "production" &&
                !(process.env.VERCEL_ENV === undefined && process.env.NODE_ENV === "production") &&
                process.env.GMAIL_CONNECT_ENABLED === "true"
              }
              syncTestEnabled={
                process.env.VERCEL_ENV !== "production" &&
                !(process.env.VERCEL_ENV === undefined && process.env.NODE_ENV === "production") &&
                process.env.GMAIL_SYNC_TEST_ENABLED === "true"
              }
            />
          </CardContent>
        </Card>
      </SettingsShell>
    </AppShell>
  );
}
