import { getProviderStatus, IMPLEMENTED_PROVIDERS, type AiProvider, DEFAULT_AI_DAILY_LIMIT, computeQuotaPeriod, formatResetTime } from "@spencare/ai";
import { AI_PROVIDERS } from "@spencare/validation";
import { getProfile, listGmailDerivedTransactionIds, type AuthContext, getProfileForDisplay } from "@spencare/domain-application";
import { SPENSA_AI_CONSENT_VERSION_CURRENT, getManagedAiQuotaUsed } from "@spencare/domain-infra";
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
  const serviceSupabase = createServiceRoleSupabaseClient();
  const [status, profile, displayProfile, gmailDerivedIds] = await Promise.all([
    getProviderStatus(ctx),
    getProfile(ctx),
    getProfileForDisplay(ctx).catch(() => null),
    listGmailDerivedTransactionIds(ctx).catch(() => []),
  ]);

  // Managed usage: only relevant when no BYOK key is configured and the managed key is present.
  let managedUsage: { used: number; limit: number; remaining: number; resetAt: Date; resetDescription: string; isNearLimit: boolean; isExhausted: boolean } | null = null;
  if (!status && process.env.GEMINI_API_KEY?.trim()) {
    try {
      const period = computeQuotaPeriod(profile?.timezone ?? null);
      const limit = Number(process.env.DEFAULT_AI_DAILY_LIMIT) || DEFAULT_AI_DAILY_LIMIT;
      const used = await getManagedAiQuotaUsed(serviceSupabase, user.id, period.periodDate);
      const remaining = Math.max(0, limit - used);
      managedUsage = {
        used, limit, remaining,
        resetAt: period.resetAt,
        resetDescription: formatResetTime(period.resetAt, period.timezone, period.timezoneAbbr),
        isNearLimit: !!(used / limit >= 0.8 && used < limit),
        isExhausted: used >= limit,
      };
    } catch { /* non-fatal */ }
  }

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
            : "Spensa works out of the box with Spenmate's default AI, with a daily message limit. Connect your own API key for unlimited use; it is encrypted and only used server-side."}
        </p>

        {managedUsage ? (
          <>
            <p className="text-xs text-muted-foreground">
              Spensa is powered by Google Gemini. Your queries and financial context are sent to Google&apos;s API.
              On the free tier, Google may use this data to improve its models.{" "}
              <a href="/privacy" className="underline underline-offset-2">Privacy policy</a>.
            </p>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Today&apos;s Usage</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex items-center justify-between text-sm">
                <span className="text-muted-foreground">Messages used today</span>
                <span className={managedUsage.isExhausted ? "font-medium text-destructive" : managedUsage.isNearLimit ? "font-medium text-amber-600 dark:text-amber-400" : "font-medium text-foreground"}>
                  {managedUsage.used} / {managedUsage.limit}
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className={`h-full rounded-full transition-all ${managedUsage.isExhausted ? "bg-destructive" : managedUsage.isNearLimit ? "bg-amber-500" : "bg-primary"}`}
                  style={{ width: `${Math.min(100, (managedUsage.used / managedUsage.limit) * 100)}%` }}
                  role="progressbar"
                  aria-valuenow={managedUsage.used}
                  aria-valuemin={0}
                  aria-valuemax={managedUsage.limit}
                  aria-label={`${managedUsage.used} of ${managedUsage.limit} daily messages used`}
                />
              </div>
              {managedUsage.isExhausted ? (
                <p className="text-xs text-destructive">Daily limit reached. Resets at {managedUsage.resetDescription}.</p>
              ) : managedUsage.isNearLimit ? (
                <p className="text-xs text-amber-600 dark:text-amber-400">
                  {managedUsage.remaining} message{managedUsage.remaining === 1 ? "" : "s"} remaining today. Resets at {managedUsage.resetDescription}.
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {managedUsage.remaining} message{managedUsage.remaining === 1 ? "" : "s"} remaining today. Resets at {managedUsage.resetDescription}.
                </p>
              )}
            </CardContent>
          </Card>
          </>
        ) : null}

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
