import { BRAND_MARK_SRC, PRODUCT_NAME } from "@/lib/brand";
import { cn } from "@/lib/utils";

interface BrandMarkProps {
  /** Rendered square size in pixels. Defaults to the rail's original 24x24 slot; the source is a scalable 28-viewBox SVG. */
  size?: number;
  /** Use when adjacent text already names the product (avoids duplicate announcements). */
  decorative?: boolean;
  className?: string;
}

/**
 * The single app mark. Replaces the per-page `<img src="/spencare-icon.svg">`
 * duplication so the asset and accessible name cannot drift between screens.
 */
export function BrandMark({ size = 24, decorative = false, className }: BrandMarkProps) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={BRAND_MARK_SRC}
      alt={decorative ? "" : PRODUCT_NAME}
      aria-hidden={decorative ? "true" : undefined}
      width={size}
      height={size}
      className={cn("shrink-0 object-contain", className)}
    />
  );
}
