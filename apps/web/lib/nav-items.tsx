import { Home as HomeIcon, Sparkles, ArrowLeftRight, MapPinned, Target, Settings as SettingsIcon, Car, PiggyBank } from "lucide-react";
import type { NavigationRailItem } from "@/components/spencare/navigation-rail";

/**
 * Canonical primary nav: Home · AI · Cash Flow · Plans · Goals · Settings.
 * Imported by every page that renders a NavigationRail so the set is never
 * duplicated or out of sync. `isNavItemActive` in lib/navigation.ts derives
 * the active state from the current pathname automatically -- no page needs
 * to hardcode it.
 *
 * Gate 4 (Plans): added between Cash Flow and Goals, matching the product
 * spec's relative ordering intent -- Plans is real-life-purpose context
 * over the same transactions Cash Flow already shows, so it sits logically
 * next to it, ahead of the two single-purpose savings/limit destinations
 * (Goals, and Budgets/Accounts which remain nested under Cash Flow/
 * Settings respectively and are not promoted to top-level nav by this
 * gate -- only Plans was asked for).
 *
 * Credit card management lives under Settings → Accounts and is not a
 * primary nav destination.
 */
export const PRIMARY_NAV_ITEMS: NavigationRailItem[] = [
  { key: "home", label: "Home", icon: <HomeIcon className="size-5" />, href: "/home" },
  { key: "spensa", label: "Spensa AI", icon: <Sparkles className="size-5" />, href: "/spensa/new" },
  { key: "cash-flow", label: "Cash Flow", icon: <ArrowLeftRight className="size-5" />, href: "/cash-flow" },
  { key: "plans", label: "Plans", icon: <MapPinned className="size-5" />, href: "/plans" },
  { key: "goals", label: "Goals", icon: <Target className="size-5" />, href: "/goals" },
  { key: "smart-save", label: "Smart Save", icon: <PiggyBank className="size-5" />, href: "/smart-save" },
  { key: "vehicles", label: "Vehicles", icon: <Car className="size-5" />, href: "/vehicles" },
  { key: "settings", label: "Settings", icon: <SettingsIcon className="size-5" />, href: "/settings/profile" },
];

/**
 * Mobile navigation split (narrow web viewports only).
 *
 * Eight destinations cannot share a 360px bottom bar without clipping labels
 * or pushing items off-screen. The bar keeps the four highest-frequency
 * finance/assistant journeys; every other destination stays one tap away in a
 * labeled "More" sheet. Both lists are derived from PRIMARY_NAV_ITEMS so a new
 * destination can never silently disappear from mobile navigation.
 */
const MOBILE_PRIMARY_KEYS = ["home", "spensa", "cash-flow", "goals"] as const;

const navItemsByKey = new Map(PRIMARY_NAV_ITEMS.map((item) => [item.key, item]));

function requireNavItem(key: string): NavigationRailItem {
  const item = navItemsByKey.get(key);
  if (!item) throw new Error(`Mobile navigation references an unknown destination: ${key}`);
  return item;
}

export const MOBILE_PRIMARY_NAV_ITEMS: NavigationRailItem[] = MOBILE_PRIMARY_KEYS.map(requireNavItem);

export const MOBILE_SECONDARY_NAV_ITEMS: NavigationRailItem[] = PRIMARY_NAV_ITEMS.filter(
  (item) => !(MOBILE_PRIMARY_KEYS as readonly string[]).includes(item.key),
);
