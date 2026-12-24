import { BRAND_WORDMARK_ON_DARK_SRC, BRAND_WORDMARK_ON_LIGHT_SRC, PRODUCT_NAME } from "@/lib/brand";
import { cn } from "@/lib/utils";

interface BrandWordmarkProps {
  /** Sets the rendered height (e.g. `h-7`); the wordmark keeps its aspect ratio. */
  className?: string;
}

/**
 * The single wordmark used on auth, legal, 2FA, OAuth consent and onboarding.
 * Reuses the landing page's light/dark assets rather than a second, hand-styled
 * text mark, so every surface shows the same Spenmate identity. The wrapper
 * carries the accessible name so dark mode (where one image is display:none)
 * never loses it.
 */
export function BrandWordmark({ className }: BrandWordmarkProps) {
  return (
    <span
      role="img"
      aria-label={PRODUCT_NAME}
      className={cn("inline-flex items-center", className)}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={BRAND_WORDMARK_ON_LIGHT_SRC}
        alt=""
        aria-hidden="true"
        width={215}
        height={53}
        className="h-full w-auto dark:hidden"
      />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={BRAND_WORDMARK_ON_DARK_SRC}
        alt=""
        aria-hidden="true"
        width={215}
        height={53}
        className="hidden h-full w-auto dark:block"
      />
    </span>
  );
}
