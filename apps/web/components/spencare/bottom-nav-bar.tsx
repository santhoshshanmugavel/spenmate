"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Ellipsis } from "lucide-react";
import { cn } from "@/lib/utils";
import { isNavItemActive } from "@/lib/navigation";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import type { NavigationRailItem } from "./navigation-rail";

/**
 * Mobile bottom navigation.
 *
 * The bar carries the four highest-frequency destinations; every remaining
 * destination lives in a labeled "More" bottom sheet. This replaces the
 * previous eight-in-one-row layout, which clipped labels and pushed the last
 * destinations off-screen at 360px. Desktop/tablet navigation is the separate
 * NavigationRail and is unchanged.
 *
 * The bar is anchored at the bottom of the app column (normal flex flow, not
 * fixed), safe-area aware, and every target is at least 44px tall. Labels are
 * rem-based and wrap rather than truncate, so user text scaling reflows the bar
 * instead of hiding destination names. Active
 * state is derived from the pathname (never hardcoded per page) and is
 * communicated with aria-current plus a shape/font change, not colour alone.
 */
export function BottomNavBar({
  items,
  moreItems = [],
  className,
}: {
  items: NavigationRailItem[];
  /** Destinations shown in the More sheet. */
  moreItems?: NavigationRailItem[];
  className?: string;
}) {
  const pathname = usePathname() ?? "";
  const [moreOpen, setMoreOpen] = useState(false);
  const activeMoreLabel = moreItems.find(
    (item) => item.active ?? isNavItemActive(pathname, item.href),
  )?.label;
  // A transparent solid outline is invisible normally (the ring is the visible
  // indicator) but forced-colors mode repaints it as a system color, so focus
  // stays visible in Windows high contrast without a variant-order dependency.
  const focusRing =
    "focus-visible:outline focus-visible:outline-2 focus-visible:outline-transparent focus-visible:ring-2 focus-visible:ring-ring";

  return (
    <nav
      aria-label="Primary"
      data-testid="bottom-nav"
      className={cn(
        "shrink-0 border-t border-border bg-background md:hidden",
        // Honor the iPhone home-indicator / Android gesture area.
        "pb-[env(safe-area-inset-bottom)]",
        className,
      )}
    >
      <ul className="mx-auto flex max-w-screen-sm items-stretch">
        {items.map((item) => {
          const active = item.active ?? isNavItemActive(pathname, item.href);
          return (
            <li key={item.key} className="min-w-0 flex-1">
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  focusRing,
                  "flex min-h-11 flex-col items-center justify-center gap-0.5 px-1 py-2",
                  active ? "text-primary" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "flex h-7 w-10 max-w-full items-center justify-center rounded-full transition-colors",
                    active && "bg-primary/15",
                  )}
                >
                  {item.icon}
                </span>
                <span
                  className={cn(
                    "w-full break-words text-center text-[0.6875rem] leading-tight",
                    active && "font-medium",
                  )}
                >
                  {item.label}
                </span>
              </Link>
            </li>
          );
        })}

        {moreItems.length > 0 ? (
          <li className="min-w-0 flex-1">
            <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
              <SheetTrigger asChild>
                <button
                  type="button"
                  aria-label={
                    activeMoreLabel
                      ? `More destinations, current section: ${activeMoreLabel}`
                      : "More destinations"
                  }
                  className={cn(
                    focusRing,
                    "flex min-h-11 w-full flex-col items-center justify-center gap-0.5 px-1 py-2",
                    activeMoreLabel ? "text-primary" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "flex h-7 w-10 max-w-full items-center justify-center rounded-full transition-colors",
                      activeMoreLabel && "bg-primary/15",
                    )}
                  >
                    <Ellipsis className="size-5" />
                  </span>
                  <span
                    className={cn(
                      "w-full break-words text-center text-[0.6875rem] leading-tight",
                      activeMoreLabel && "font-medium",
                    )}
                  >
                    More
                  </span>
                </button>
              </SheetTrigger>
              <SheetContent
                side="bottom"
                className="max-h-[70dvh] overflow-y-auto pb-[calc(1rem+env(safe-area-inset-bottom))]"
              >
                <SheetHeader>
                  <SheetTitle>More</SheetTitle>
                  <SheetDescription>All other Spenmate sections.</SheetDescription>
                </SheetHeader>
                <nav aria-label="More destinations">
                  <ul className="grid gap-1">
                    {moreItems.map((item) => {
                      const active = item.active ?? isNavItemActive(pathname, item.href);
                      return (
                        <li key={item.key}>
                          <Link
                            href={item.href}
                            aria-current={active ? "page" : undefined}
                            onClick={() => setMoreOpen(false)}
                            className={cn(
                              focusRing,
                              "flex min-h-11 items-center gap-3 rounded-lg px-3 py-2 text-sm",
                              active
                                ? "bg-primary/10 text-primary"
                                : "text-foreground hover:bg-muted",
                            )}
                          >
                            <span aria-hidden="true" className="flex size-5 items-center justify-center">
                              {item.icon}
                            </span>
                            <span>{item.label}</span>
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                </nav>
              </SheetContent>
            </Sheet>
          </li>
        ) : null}
      </ul>
    </nav>
  );
}
