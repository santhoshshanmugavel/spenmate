"use client";

import { createElement, useState } from "react";
import { Store } from "lucide-react";
import { cn } from "@/lib/utils";
import { getCategoryIcon } from "@/lib/category-icons";

interface MerchantIdentityProps {
  canonicalName?: string | null;
  logoUrl?: string | null;
  /** Lucide icon name from the categories.icon column (e.g. "Utensils", "Car"). */
  categoryIconName?: string | null;
  size?: "sm" | "md";
  className?: string;
}

const FALLBACK_COLORS = [
  "bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300",
  "bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300",
  "bg-purple-100 text-purple-700 dark:bg-purple-900/40 dark:text-purple-300",
  "bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300",
  "bg-pink-100 text-pink-700 dark:bg-pink-900/40 dark:text-pink-300",
  "bg-teal-100 text-teal-700 dark:bg-teal-900/40 dark:text-teal-300",
  "bg-yellow-100 text-yellow-700 dark:bg-yellow-900/40 dark:text-yellow-300",
  "bg-indigo-100 text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300",
];

// Explicit icon-name → color so the same category always uses the same semantic color.
const CATEGORY_ICON_COLORS: Record<string, string> = {
  Utensils: "bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300",
  Pizza:    "bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300",
  Coffee:   "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300",
  Wine:     "bg-purple-100 text-purple-700 dark:bg-purple-900/40 dark:text-purple-300",
  Car:      "bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300",
  Bus:      "bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300",
  Train:    "bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300",
  Bike:     "bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300",
  Plane:    "bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300",
  Globe:    "bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300",
  Map:      "bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300",
  ShoppingBag:  "bg-purple-100 text-purple-700 dark:bg-purple-900/40 dark:text-purple-300",
  ShoppingCart: "bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300",
  Shirt:    "bg-purple-100 text-purple-700 dark:bg-purple-900/40 dark:text-purple-300",
  Home:     "bg-teal-100 text-teal-700 dark:bg-teal-900/40 dark:text-teal-300",
  Building: "bg-teal-100 text-teal-700 dark:bg-teal-900/40 dark:text-teal-300",
  Zap:      "bg-yellow-100 text-yellow-700 dark:bg-yellow-900/40 dark:text-yellow-300",
  Droplets: "bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300",
  Flame:    "bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300",
  Wifi:     "bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300",
  Smartphone: "bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300",
  Heart:    "bg-pink-100 text-pink-700 dark:bg-pink-900/40 dark:text-pink-300",
  Stethoscope: "bg-pink-100 text-pink-700 dark:bg-pink-900/40 dark:text-pink-300",
  Pill:     "bg-pink-100 text-pink-700 dark:bg-pink-900/40 dark:text-pink-300",
  Dumbbell: "bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300",
  BookOpen: "bg-indigo-100 text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300",
  GraduationCap: "bg-indigo-100 text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300",
  Tv:       "bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300",
  Monitor:  "bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300",
  Music:    "bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300",
  Gamepad2: "bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300",
  Camera:   "bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300",
  Briefcase: "bg-slate-100 text-slate-700 dark:bg-slate-800/60 dark:text-slate-300",
  Building2: "bg-slate-100 text-slate-700 dark:bg-slate-800/60 dark:text-slate-300",
  Wrench:   "bg-slate-100 text-slate-700 dark:bg-slate-800/60 dark:text-slate-300",
  Fuel:     "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300",
  PiggyBank: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300",
  Landmark:  "bg-slate-100 text-slate-700 dark:bg-slate-800/60 dark:text-slate-300",
  CreditCard: "bg-slate-100 text-slate-700 dark:bg-slate-800/60 dark:text-slate-300",
  Gift:     "bg-pink-100 text-pink-700 dark:bg-pink-900/40 dark:text-pink-300",
  Baby:     "bg-pink-100 text-pink-700 dark:bg-pink-900/40 dark:text-pink-300",
  Dog:      "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300",
  Scissors: "bg-pink-100 text-pink-700 dark:bg-pink-900/40 dark:text-pink-300",
  Newspaper: "bg-slate-100 text-slate-700 dark:bg-slate-800/60 dark:text-slate-300",
  Trees:    "bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300",
};

function stableColor(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) & 0xffff;
  return FALLBACK_COLORS[h % FALLBACK_COLORS.length]!;
}

/**
 * Merchant avatar: initials circle with stable hash colour, logo-ready for Phase 5.
 * Used as the visual identity chip in autocomplete rows and detail views.
 */
export function MerchantIdentity({ canonicalName, logoUrl, categoryIconName, size = "md", className }: MerchantIdentityProps) {
  const [failedLogoUrl, setFailedLogoUrl] = useState<string | null>(null);
  const CategoryIcon = getCategoryIcon(categoryIconName ?? null);
  // Return null only when there is truly nothing to show
  if (!logoUrl && !CategoryIcon && canonicalName == null) return null;

  const dim = size === "sm" ? "h-8 w-8 text-[11px]" : "h-10 w-10 text-xs";
  const iconDim = size === "sm" ? "h-4 w-4" : "h-5 w-5";
  const categoryColor = CATEGORY_ICON_COLORS[categoryIconName ?? ""] ?? stableColor(categoryIconName ?? "");

  if (logoUrl && logoUrl !== failedLogoUrl) {
    return (
      <span className={cn("inline-flex flex-shrink-0 items-center justify-center rounded-lg overflow-hidden bg-muted", dim, className)}>
        <img
          src={logoUrl}
          alt={canonicalName ?? ""}
          loading="lazy"
          decoding="async"
          className={cn("rounded-lg object-contain", dim)}
          onError={() => setFailedLogoUrl(logoUrl)}
        />
      </span>
    );
  }

  // Category icon takes precedence over the generic Store fallback.
  // When no logo is available, the category color+icon communicates what the
  // transaction is; the merchant name is still visible as text in the row.
  if (CategoryIcon) {
    return (
      <span
        className={cn(
          "inline-flex flex-shrink-0 items-center justify-center rounded-full",
          dim,
          categoryColor,
          className,
        )}
        aria-hidden="true"
      >
        {createElement(CategoryIcon, { className: iconDim })}
      </span>
    );
  }

  // Unresolved merchant fallback: one neutral muted Store icon.
  // Never hash-colored — a different color per commitment would create false
  // visual distinction between records that simply haven't been matched yet.
  return (
    <span
      className={cn(
        "inline-flex flex-shrink-0 items-center justify-center rounded-full",
        dim,
        "bg-muted text-muted-foreground",
        className,
      )}
      aria-hidden="true"
    >
      <Store className={iconDim} />
    </span>
  );
}
