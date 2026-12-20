/**
 * Server-only helpers for Managed AI availability.
 *
 * These read `process.env` and must only be imported from Server Components,
 * Route Handlers or Server Actions -- never from a "use client" module.
 * They return plain booleans: the managed API key itself never crosses to
 * the browser.
 *
 * Activation gate: `SUBQ_API_KEY` presence is the sole requirement.
 * No separate feature flag: the credential IS the authorization.
 */

/**
 * True only when managed AI can actually serve a request: the platform
 * SubQ API key is configured and the provider is SubQ. This is a
 * configuration check, not proof of authentication or availability:
 * provider auth failures still surface at request time.
 */
export function isManagedAiAvailable(): boolean {
  // SUBQ_API_KEY is the canonical managed credential.
  if (!process.env.SUBQ_API_KEY?.trim()) return false;
  // SubQ is the only managed provider -- the key is a SubQ key. Any other
  // override would pair the key with an incompatible adapter and fail only
  // at request time, so it is reported as unavailable here instead.
  const override = process.env.SPENCARE_MANAGED_AI_PROVIDER?.trim();
  return !override || override === "subq";
}
