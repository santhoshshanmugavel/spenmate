"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

const TABS = [
  { label: "Overview",         href: "/smart-save" },
  { label: "Activity",         href: "/smart-save/activity" },
  { label: "Settings",         href: "/smart-save/settings" },
  { label: "Release Savings",  href: "/smart-save/release" },
] as const;

export function SmartSaveTabs() {
  const pathname = usePathname();
  return (
    <nav aria-label="Smart Save sections" className="flex gap-1 border-b border-border mb-6">
      {TABS.map((tab) => {
        const active =
          tab.href === "/smart-save"
            ? pathname === "/smart-save"
            : pathname.startsWith(tab.href);
        return (
          <Link
            key={tab.href}
            href={tab.href}
            className={cn(
              "px-4 py-2 text-sm font-medium -mb-px border-b-2 transition-colors",
              active
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
            aria-current={active ? "page" : undefined}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
