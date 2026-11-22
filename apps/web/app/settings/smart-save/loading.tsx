import { SettingsShell } from "@/components/spencare/settings-nav";

export default function Loading() {
  return (
    <SettingsShell active="smart-save">
      <div className="space-y-6">
        <div className="space-y-1">
          <div className="h-7 w-32 animate-pulse rounded bg-muted" />
          <div className="h-4 w-72 animate-pulse rounded bg-muted" />
        </div>
        {[0, 1].map((i) => (
          <div key={i} className="rounded-2xl border border-border bg-card overflow-hidden">
            <div className="h-14 animate-pulse bg-muted/50" />
            <div className="p-6 space-y-4">
              <div className="h-4 w-48 animate-pulse rounded bg-muted" />
              <div className="h-24 animate-pulse rounded bg-muted" />
            </div>
          </div>
        ))}
      </div>
    </SettingsShell>
  );
}
