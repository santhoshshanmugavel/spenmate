import Link from "next/link";
import { getProfile, listMcpSessions, type AuthContext, getProfileForDisplay,
} from "@spencare/domain-application";
import { AppShell } from "@/components/spencare/app-shell";
import { NavigationRail } from "@/components/spencare/navigation-rail";
import { PRIMARY_NAV_ITEMS } from "@/lib/nav-items";
import { PrivacyModeToggle } from "@/components/spencare/privacy-mode-toggle";
import { NotificationBell } from "@/components/spencare/notification-bell";
import { SettingsShell } from "@/components/spencare/settings-nav";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";
import { requestOrigin } from "@/lib/request-origin";
import { McpSessionManager } from "./mcp-session-manager";

/**
 * `/settings/mcp` -- Phase 18 decision #3's minimum secure MCP token
 * management surface. Follows the exact same shell/fetch pattern as
 * `/settings/ai` (Phase 17): a Server Component resolves `AuthContext`
 * from the verified session, fetches the initial (token-free) session
 * list server-side, and hands it to a "use client" manager component as a
 * plain serializable prop. No plaintext token ever passes through this
 * page -- `listMcpSessions` never returns one (mcpSessionsRepo.ts's
 * `McpSessionStatus` view has no `token_hash`/token field at all).
 *
 * There is no dedicated screen mockup or DDG step for this surface
 * (flagged MISSING during Phase 18 reconnaissance) -- layout here follows
 * the existing Settings visual pattern per Decision 3 rather than any
 * screen-literal design.
 */
export default async function McpSettingsPage() {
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
  const [sessions, profile, origin, displayProfile] = await Promise.all([listMcpSessions(ctx), getProfile(ctx), requestOrigin(), getProfileForDisplay(ctx).catch(() => null)]);
  const mcpServerUrl = `${origin}/api/mcp`;

  const navAvatarUrl: string | null = displayProfile?.avatarSignedUrl ?? (user.user_metadata?.avatar_url as string | null ?? null);
  return (
    <AppShell
      rail={
        <NavigationRail
          items={PRIMARY_NAV_ITEMS}
          extraFooterSlot={<><PrivacyModeToggle initialEnabled={profile?.privacy_mode_enabled ?? false} /><NotificationBell /></>}
          userProfile={{ name: profile?.display_name ?? null, email: user.email ?? "", avatarUrl: navAvatarUrl }}
        />
      }
    >
      <SettingsShell active="mcp">
        <h1 className="text-2xl font-semibold text-foreground">MCP Access</h1>
        <p className="text-sm text-muted-foreground">
          Generate a token to let an MCP client (like Claude Desktop) read your finances or
          propose changes. An MCP client can never confirm or execute a proposal: financial
          confirmation happens only in Spenmate, at the approval link every proposal returns.
        </p>

        <PendingMcpProposals userId={user.id} supabase={supabase} privacyMode={profile?.privacy_mode_enabled ?? false} />

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Tokens</CardTitle>
          </CardHeader>
          <CardContent>
            <McpSessionManager initialSessions={sessions} mcpServerUrl={mcpServerUrl} />
          </CardContent>
        </Card>
      </SettingsShell>
    </AppShell>
  );
}

/**
 * Pending MCP proposals awaiting the user's confirmation -- the in-app
 * discoverability net behind every `approvalPath`. Each row links to the
 * generic approval page (`session` is optional there; only the transfer branch
 * requires it). Renders through the user's own RLS-scoped client.
 */
async function PendingMcpProposals({ userId, supabase, privacyMode }: { userId: string; supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>; privacyMode: boolean }) {
  const { data: rows, error } = await supabase
    .from("pending_confirmations")
    .select("id, command_type, preview, status, expires_at, created_at")
    .eq("user_id", userId)
    .eq("source", "mcp")
    .eq("status", "pending")
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: false })
    .limit(10);
  if (error || !rows || rows.length === 0) return null;

  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle className="text-base">Pending actions from MCP</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {rows.map((row) => {
          const preview = (row.preview ?? {}) as { summary?: unknown };
          return (
            <div key={row.id} className="flex items-center justify-between gap-4" data-pending-proposal={row.id}>
              <div className="min-w-0">
                <p className="truncate text-sm text-foreground">
                  {/* Stored summaries can hold real amounts. */}
                  {!privacyMode && typeof preview.summary === "string" ? preview.summary : "Pending proposal"}
                </p>
                <p className="text-xs text-muted-foreground">{row.command_type}</p>
              </div>
              <Button asChild variant="outline" size="touch">
                <Link href={`/settings/mcp/approve?confirmation=${encodeURIComponent(row.id)}`}>
                  Review &amp; confirm
                </Link>
              </Button>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
