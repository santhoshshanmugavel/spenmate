/**
 * Server-only helpers for the managed AI feature flag.
 *
 * These read `process.env` and must only be imported from Server Components,
 * Route Handlers or Server Actions -- never from a "use client" module.
 * They return plain booleans: the managed API key itself never crosses to
 * the browser.
 */

/** The flag is on only for the exact string "true" (matches the resolver). */
export function isManagedAiEnabled(): boolean {
  return process.env.MANAGED_AI_ENABLED === "true";
}

/**
 * True only when managed AI can actually serve a request: the flag is on AND
 * a platform key is configured. The UI must use this -- not the flag alone --
 * so it never reports managed AI as available/active while the resolver
 * would return `managed_ai_misconfigured`.
 */
export function isManagedAiAvailable(): boolean {
  return isManagedAiEnabled() && Boolean(process.env.SPENCARE_MANAGED_AI_API_KEY?.trim());
}
