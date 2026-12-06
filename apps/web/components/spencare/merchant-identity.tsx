"use client";

import { useState } from "react";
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

const AVATAR_COLORS = [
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
  return AVATAR_COLORS[h % AVATAR_COLORS.length]!;
}

/**
 * Merchant avatar: initials circle with stable hash colour, logo-ready for Phase 5.
 * Used as the visual identity chip in autocomplete rows and detail views.
 */
export function MerchantIdentity({ canonicalName, logoUrl, categoryIconName, size = "md", className }: MerchantIdentityProps) {
  const [logoError, setLogoError] = useState(false);
  const CategoryIcon = getCategoryIcon(categoryIconName ?? null);
  // Return null only when there is truly nothing to show
  if (!logoUrl && !CategoryIcon && canonicalName == null) return null;

  const dim = size === "sm" ? "h-8 w-8 text-[11px]" : "h-10 w-10 text-xs";
  const iconDim = size === "sm" ? "h-4 w-4" : "h-5 w-5";
  // Category icons hash on category name so the same category always uses the same color.
  // Unknown-merchant Store fallback hashes on merchant name for per-merchant stability.
  const categoryColor = stableColor(categoryIconName ?? "");
  const fallbackColor = stableColor(canonicalName ?? "");

  if (logoUrl && !logoError) {
    return (
      <span className={cn("inline-flex flex-shrink-0 items-center justify-center rounded-lg overflow-hidden bg-muted", dim, className)}>
        <img
          src={logoUrl}
          alt={canonicalName ?? ""}
          loading="lazy"
          decoding="async"
          className={cn("rounded-lg object-contain", dim)}
          onError={() => setLogoError(true)}
        />
      </span>
    );
  }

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
        <CategoryIcon className={iconDim} />
      </span>
    );
  }

  return (
    <span
      className={cn(
        "inline-flex flex-shrink-0 items-center justify-center rounded-full",
        dim,
        fallbackColor,
        className,
      )}
      aria-hidden="true"
    >
      <Store className={iconDim} />
    </span>
  );
}
