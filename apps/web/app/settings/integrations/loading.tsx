import { AppShell } from "@/components/spencare/app-shell";
import { NavigationRail } from "@/components/spencare/navigation-rail";
import { PRIMARY_NAV_ITEMS } from "@/lib/nav-items";
import { SettingsShell } from "@/components/spencare/settings-nav";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

export default function IntegrationsSettingsLoading() {
  return (
    <AppShell rail={<NavigationRail items={PRIMARY_NAV_ITEMS} />}>
      <SettingsShell active="integrations">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-4 w-72" />
        <Card>
          <CardHeader>
            <Skeleton className="h-5 w-24" />
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-start gap-4">
              <Skeleton className="size-10 rounded-lg" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-5 w-32" />
                <Skeleton className="h-4 w-64" />
              </div>
            </div>
            <Skeleton className="h-20 w-full rounded-lg" />
            <Skeleton className="h-9 w-32 rounded-md" />
          </CardContent>
        </Card>
      </SettingsShell>
    </AppShell>
  );
}
