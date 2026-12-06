/**
 * Server-side only. Fetches logo image bytes from Logo.dev API.
 * Never call from client code. Never log or expose LOGO_DEV_API_KEY.
 * Per spec §14: bytes downloaded and stored locally; Logo.dev URL never
 * linked directly in the UI.
 *
 * Logo.dev Community plan: 500 credits/month, 2 credits per logo fetch,
 * 100 requests/minute rate limit. Attribution required: https://logo.dev
 */

export interface LogoResult {
  bytes: Uint8Array;
  mimeType: string;   // "image/png" | "image/svg+xml" | "image/webp"
}

/** Discriminated outcome for callers that need to distinguish 402 vs 429. */
export type LogoFetchOutcome =
  | { status: "ok"; result: LogoResult }
  | { status: "not_found" }
  | { status: "quota_exceeded" }   // 402 — stop seeding, credits exhausted
  | { status: "rate_limited" }     // 429 — back off and retry
  | { status: "error"; httpStatus?: number };  // network error or unexpected HTTP status

/**
 * Fetches a logo for the given domain via the Logo.dev Logos API.
 * Returns null when:
 * - No logo found (404)
 * - Quota exceeded (402)
 * - Rate limited (429) — caller should back off
 * - Any network error
 *
 * shortcut: format is always ?format=png for consistent storage; Logo.dev
 * also supports svg. Upgrade if SVG support is requested in a future phase.
 */
export async function fetchLogoViaApi(domain: string): Promise<LogoResult | null> {
  const outcome = await fetchLogoWithOutcome(domain);
  return outcome.status === "ok" ? outcome.result : null;
}

/**
 * Like fetchLogoViaApi but returns a typed outcome so callers (e.g. the seeder)
 * can distinguish quota exhaustion (stop) from rate-limiting (back off).
 * Charged at 2 credits per successful fetch (Community plan).
 */
export async function fetchLogoWithOutcome(domain: string): Promise<LogoFetchOutcome> {
  // Seeding uses the publishable key on the CDN (pk_ works; sk_ returns 401 on img.logo.dev)
  const apiKey = process.env["LOGO_DEV_PUBLISHABLE_KEY"];
  if (!apiKey) return { status: "error" };

  const url = `https://img.logo.dev/${encodeURIComponent(domain)}?token=${apiKey}&format=png&size=128&fallback=404`;

  let response: Response;
  try {
    response = await fetch(url, {
      headers: { "User-Agent": "spencare-merchant-identity/1.0" },
    });
  } catch {
    return { status: "error" };
  }

  if (response.status === 404) return { status: "not_found" };
  if (response.status === 402) return { status: "quota_exceeded" };
  if (response.status === 429) return { status: "rate_limited" };
  if (!response.ok) return { status: "error", httpStatus: response.status };

  const contentType = response.headers.get("content-type") ?? "image/png";
  const mimeType = contentType.split(";")[0]!.trim();
  const buffer = await response.arrayBuffer();
  return { status: "ok", result: { bytes: new Uint8Array(buffer), mimeType } };
}
