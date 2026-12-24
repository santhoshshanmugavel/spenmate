/**
 * Single source of truth for the Strict-Transport-Security policy. Both the
 * proxy (HTML/API/redirect responses, see security-headers.ts) and next.config.ts
 * (routes the proxy matcher excludes, e.g. /_next/static and favicon) import
 * this value so they can never disagree again.
 *
 * Deliberately conservative for the domain cutover:
 *  - SHORT max-age (one day): a mistake is recoverable within a day.
 *  - NO includeSubDomains: the apex is about to start serving this header, and
 *    includeSubDomains there would pin every current and future subdomain.
 *  - NO preload: preload is effectively irreversible.
 *
 * Do NOT raise max-age, add includeSubDomains or add preload without a
 * separately verified rollout plan and explicit owner approval.
 * This module must stay dependency-free (it is imported by next.config.ts).
 */
export const STRICT_TRANSPORT_SECURITY = "max-age=86400";
