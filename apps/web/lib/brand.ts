/**
 * Product brand identity.
 *
 * Spenmate is the product name; Spensa is the AI assistant and keeps its own
 * identity. These constants are DISPLAY names only: technical identifiers
 * (package scope, environment variables, cookies, MCP server name, OAuth
 * clients, storage buckets and URLs) intentionally remain "spencare" during
 * the initial rebrand.
 *
 * The existing landing-page assets under `public/images/brand/` are the
 * source of truth for the visual identity.
 */
export const PRODUCT_NAME = "Spenmate";
export const ASSISTANT_NAME = "Spensa";

/** Vector app mark for in-app chrome (rail, wordmark lockups). */
export const BRAND_MARK_SRC = "/images/brand/spenmate-icon.svg";
/** Raster icon set exported from the same vector mark. */
export const BRAND_ICON_192_SRC = "/images/brand/icon-192.png";
export const BRAND_ICON_512_SRC = "/images/brand/icon-512.png";
export const BRAND_MASKABLE_512_SRC = "/images/brand/icon-maskable-512.png";
export const BRAND_APPLE_ICON_SRC = "/images/brand/apple-touch-icon.png";
/** Wordmark for dark surfaces (white lettering). */
export const BRAND_WORDMARK_ON_DARK_SRC = "/images/brand/spenmate-logo-dark.png";
/** Wordmark for light surfaces (ink lettering). */
export const BRAND_WORDMARK_ON_LIGHT_SRC = "/images/brand/spenmate-logo-light.png";
