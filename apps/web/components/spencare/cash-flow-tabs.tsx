import Link from "next/link";
import { cn } from "@/lib/utils";

/**
 * Minimal link-based ROUTE switcher between the top-level Cash Flow pages
 * (Overview, Transactions, Budgets, Upcoming). This is distinct from the
 * in-page "Recent Transactions / Upcoming Bills" tab switcher SP-081
 * itself describes (a same-page preview toggle inside the new Overview
 * page, built with Radix `Tabs` in `cash-flow-overview.tsx`, not here) --
 * this component only ever does cross-page navigation between sibling
 * routes under `/cash-flow/*`.
 *
 * Phase 13 adds "Overview" (`/cash-flow`, the new landing page) as the
 * first entry; Budgets stays a peer tab here per the locked decision to
 * keep `/cash-flow/budgets` reachable without inventing a redundant
 * "Budgets" entry inside the new page's own in-page switcher.
 */
export function CashFlowTabs({
  active,
  pendingReviewCount,
}: {
  active: "overview" | "transactions" | "budgets" | "upcoming" | "analytics" | "review";
  pendingReviewCount?: number;
}) {
  const tabs = [
    { key: "overview" as const, label: "Overview", href: "/cash-flow" },
    { key: "transactions" as const, label: "Transactions", href: "/cash-flow/transactions" },
    { key: "budgets" as const, label: "Budgets", href: "/cash-flow/budgets" },
    { key: "upcoming" as const, label: "Commitments", href: "/cash-flow/upcoming" },
    { key: "analytics" as const, label: "Analytics", href: "/cash-flow/analytics" },
    { key: "review" as const, label: "Review", href: "/cash-flow/review" },
  ];
  return (
    <div className="flex gap-1 overflow-x-auto border-b border-border scrollbar-none">
      {tabs.map((tab) => (
        <Link
          key={tab.key}
          href={tab.href}
          className={cn(
            "relative shrink-0 whitespace-nowrap px-3 py-2 text-sm font-medium",
            tab.key === active
              ? "border-b-2 border-primary text-foreground"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {tab.label}
          {tab.key === "review" && pendingReviewCount != null && pendingReviewCount > 0 ? (
            <span
              aria-label={`${pendingReviewCount} pending`}
              className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-none text-primary-foreground"
            >
              {pendingReviewCount > 99 ? "99+" : pendingReviewCount}
            </span>
          ) : null}
        </Link>
      ))}
    </div>
  );
}
