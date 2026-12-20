"use client";

import { createElement, useState } from "react";
import { Store } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  getCategoryIcon,
  getCategoryIconByName,
  getCategoryColor,
  CATEGORY_NAME_TO_ICON,
} from "@/lib/category-icons";

interface MerchantIdentityProps {
  canonicalName?: string | null;
  logoUrl?: string | null;
  /** Lucide icon name from the categories.icon column (e.g. "Utensils", "Car"). */
  categoryIconName?: string | null;
  /** Category display name — used as a fallback when categoryIconName is null. */
  categoryName?: string | null;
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

function stableColor(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) & 0xffff;
  return FALLBACK_COLORS[h % FALLBACK_COLORS.length]!;
}

/**
 * Universal identity avatar: logo → category icon (with color) → Store fallback.
 * When no logo is available, uses the category icon and its semantic color.
 * Falls back to a neutral Store icon only when no category identity is available.
 */
export function MerchantIdentity({ canonicalName, logoUrl, categoryIconName, categoryName, size = "md", className }: MerchantIdentityProps) {
  const [failedLogoUrl, setFailedLogoUrl] = useState<string | null>(null);
  // Resolve icon: stored icon name first, then name-based fallback for system categories.
  const CategoryIcon = getCategoryIcon(categoryIconName ?? null) ?? getCategoryIconByName(categoryName ?? null);
  const resolvedIconName = categoryIconName ?? (categoryName ? CATEGORY_NAME_TO_ICON[categoryName] : undefined) ?? null;
  // Return null only when there is truly nothing to show
  if (!logoUrl && !CategoryIcon && canonicalName == null) return null;

  const dim = size === "sm" ? "h-8 w-8 text-[11px]" : "h-10 w-10 text-xs";
  const iconDim = size === "sm" ? "h-4 w-4" : "h-5 w-5";
  const categoryColor = getCategoryColor(resolvedIconName, categoryName) || stableColor(resolvedIconName ?? categoryName ?? "");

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
