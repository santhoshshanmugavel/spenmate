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
} from "@/components/ui/sheet";
import type { NavigationRailItem } from "./navigation-rail";

/** How many destinations sit directly on the bar; the rest live under "More". */
const MAX_BAR_ITEMS = 5;
const BAR_ITEMS_WITH_MORE = MAX_BAR_ITEMS - 1;

/**
 * Mobile bottom navigation -- a floating rounded "pill" like the native
 * Android / Instagram / ChatGPT pattern. It renders the SAME primary
 * destinations as NavigationRail so a user's mental model carries across
 * viewports, but never more than five slots: the first four destinations
 * sit on the bar and every remaining one opens from a "More" bottom sheet.
 * A fixed slot count means labels can never be cut off or push the bar
 * wider than the screen, on any phone width or in the installed PWA.
 *
 * The bar floats above the bottom edge (offset by the home-indicator /
 * gesture-area safe-area inset), is pinned to the viewport with `fixed`, and
 * hides from `md:` up where the left rail returns. The two never render at
 * the same time.
 *
 * Deliberately NOT reactive to item.active -- same convention as the rail:
 * the current pathname drives the active state so no page has to hardcode it
 * or risk the badge drifting from the actual route.
 */
export function BottomNavBar({
  items,
  className,
}: {
  items: NavigationRailItem[];
  className?: string;
}) {
  const pathname = usePathname() ?? "";
  const [moreOpen, setMoreOpen] = useState(false);

  const needsMore = items.length > MAX_BAR_ITEMS;
  const barItems = needsMore ? items.slice(0, BAR_ITEMS_WITH_MORE) : items;
  const moreItems = needsMore ? items.slice(BAR_ITEMS_WITH_MORE) : [];

  const isActive = (item: NavigationRailItem) =>
    item.active ?? isNavItemActive(pathname, item.href);
  const moreActive = moreItems.some(isActive);

  const slot =
    "flex min-h-12 w-full min-w-0 flex-col items-center justify-center gap-0.5 rounded-full px-1 py-1.5 text-[10px] leading-tight font-medium transition-colors";

  return (
    <>
      <nav
        aria-label="Primary"
        className={cn(
          // The <nav> itself is a transparent, click-through, viewport-wide
          // layer; the visible pill is the <ul>. `max-w-full` + `px-3` keep it
          // inside the screen on every width.
          "pointer-events-none fixed inset-x-0 bottom-0 z-40 max-w-full px-3 md:hidden",
          // Float above the iPhone home-indicator / Android gesture area.
          "pb-[max(0.75rem,env(safe-area-inset-bottom))]",
          className,
        )}
      >
        <ul className="pointer-events-auto mx-auto flex max-w-md items-stretch gap-1 rounded-full border border-border bg-card/95 p-1.5 shadow-lg backdrop-blur supports-[backdrop-filter]:bg-card/85">
          {barItems.map((item) => {
            const active = isActive(item);
            return (
              <li key={item.key} className="min-w-0 flex-1 basis-0">
                <Link
                  href={item.href}
                  aria-label={item.label}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    slot,
                    active
                      ? "bg-primary/15 text-primary"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <span aria-hidden="true" className="flex items-center justify-center">
                    {item.icon}
                  </span>
                  <span className="w-full truncate text-center">{item.label}</span>
                </Link>
              </li>
            );
          })}
          {needsMore ? (
            <li className="min-w-0 flex-1 basis-0">
              <button
                type="button"
                aria-label="More"
                aria-haspopup="dialog"
                aria-expanded={moreOpen}
                onClick={() => setMoreOpen(true)}
                className={cn(
                  slot,
                  moreActive
                    ? "bg-primary/15 text-primary"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <span aria-hidden="true" className="flex items-center justify-center">
                  <Ellipsis className="size-5" />
                </span>
                <span className="w-full truncate text-center">More</span>
              </button>
            </li>
          ) : null}
        </ul>
      </nav>

      {needsMore ? (
        <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
          <SheetContent
            side="bottom"
            className="rounded-t-3xl px-4 pt-2 pb-[max(1.25rem,env(safe-area-inset-bottom))] md:hidden"
          >
            <SheetHeader className="px-0">
              <SheetTitle>More</SheetTitle>
              <SheetDescription className="sr-only">
                Additional destinations
              </SheetDescription>
            </SheetHeader>
            <ul className="grid grid-cols-2 gap-2">
              {moreItems.map((item) => {
                const active = isActive(item);
                return (
                  <li key={item.key}>
                    <Link
                      href={item.href}
                      aria-current={active ? "page" : undefined}
                      onClick={() => setMoreOpen(false)}
                      className={cn(
                        "flex min-h-12 items-center gap-3 rounded-2xl border border-border px-4 py-3 text-sm font-medium transition-colors",
                        active
                          ? "border-primary/40 bg-primary/10 text-primary"
                          : "text-foreground hover:bg-muted",
                      )}
                    >
                      <span aria-hidden="true" className="flex items-center justify-center">
                        {item.icon}
                      </span>
                      <span className="min-w-0 truncate">{item.label}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </SheetContent>
        </Sheet>
      ) : null}
    </>
  );
}
