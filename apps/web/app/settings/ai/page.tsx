import { getProviderStatus, IMPLEMENTED_PROVIDERS, type AiProvider } from "@spencare/ai";
import { AI_PROVIDERS } from "@spencare/validation";
import { getProfile, listGmailDerivedTransactionIds, type AuthContext, getProfileForDisplay } from "@spencare/domain-application";
import { SPENSA_AI_CONSENT_VERSION_CURRENT } from "@spencare/domain-infra";
import { AppShell } from "@/components/spencare/app-shell";
import { NavigationRail } from "@/components/spencare/navigation-rail";
import { PRIMARY_NAV_ITEMS } from "@/lib/nav-items";
import { PrivacyModeToggle } from "@/components/spencare/privacy-mode-toggle";
import { NotificationBell } from "@/components/spencare/notification-bell";
import { SettingsShell } from "@/components/spencare/settings-nav";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";
import { AiProviderManager } from "./ai-provider-manager";
import { SpensaAiConsentCard } from "./spensa-ai-consent-card";

export default async function AiProviderSettingsPage() {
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
  const [status, profile, displayProfile, gmailDerivedIds] = await Promise.all([
    getProviderStatus(ctx),
    getProfile(ctx),
    getProfileForDisplay(ctx).catch(() => null),
    listGmailDerivedTransactionIds(ctx).catch(() => []),
  ]);

  const navAvatarUrl: string | null =
    displayProfile?.avatarSignedUrl ??
    (user.user_metadata?.avatar_url as string | null ?? null);

  const hasGmailDerivedTransactions = gmailDerivedIds.length > 0;
  const hasExistingConsent = profile?.spensa_ai_consent_at != null;
  // Show the consent card when Gmail-derived transactions exist (gate is active)
  // OR when the user has previously granted consent (they must be able to revoke it
  // even after all Gmail-derived transactions are deleted or Gmail is disconnected).
  const showConsentCard = hasGmailDerivedTransactions || hasExistingConsent;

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
      <SettingsShell active="ai">
        <h1 className="text-2xl font-semibold text-foreground">AI Provider</h1>
        <p className="text-sm text-muted-foreground">
          {status
            ? "Spensa is using your own API key. It is encrypted and only ever used server-side to talk to your chosen provider."
            : "Spensa works out of the box with Spencare's default AI, with a daily message limit. Connect your own API key for unlimited use; it is encrypted and only used server-side."}
        </p>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Spensa&apos;s Brain</CardTitle>
          </CardHeader>
          <CardContent>
            <AiProviderManager
              initialStatus={status}
              providers={AI_PROVIDERS as readonly AiProvider[]}
              implementedProviders={IMPLEMENTED_PROVIDERS}
            />
          </CardContent>
        </Card>

        {showConsentCard && (
          <SpensaAiConsentCard
            consentAt={profile?.spensa_ai_consent_at ?? null}
            consentVersion={profile?.spensa_ai_consent_version ?? null}
            currentVersion={SPENSA_AI_CONSENT_VERSION_CURRENT}
            hasGmailDerivedTransactions={hasGmailDerivedTransactions}
          />
        )}
      </SettingsShell>
    </AppShell>
  );
}
