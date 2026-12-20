import { IMPLEMENTED_PROVIDERS } from "@spencare/ai";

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
 * True only when managed AI can actually serve a request: the flag is on, a
 * platform key is configured, and the configured managed provider has a real
 * adapter (the same three checks the resolver applies before building one).
 * Adapter construction failures remain runtime-only and cannot be predicted
 * here, so the UI must still treat managed as "available", not "proven".
 */
export function isManagedAiAvailable(): boolean {
  if (!isManagedAiEnabled()) return false;
  if (!process.env.SPENCARE_MANAGED_AI_API_KEY?.trim()) return false;
  const requested = process.env.SPENCARE_MANAGED_AI_PROVIDER?.trim();
  const provider = requested ? requested : "google";
  return (IMPLEMENTED_PROVIDERS as readonly string[]).includes(provider);
}
