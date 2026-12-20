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
 * True only when managed AI can actually serve a request: the flag is on and
 * the platform SubQ API key is configured. SubQ is the default managed
 * provider and is always buildable when the key is present; adapter
 * construction failures remain runtime-only and cannot be predicted here, so
 * the UI must still treat managed as "available", not "proven".
 */
export function isManagedAiAvailable(): boolean {
  if (!isManagedAiEnabled()) return false;
  // SUBQ_API_KEY is the canonical managed credential (matches the resolver).
  if (!process.env.SUBQ_API_KEY?.trim()) return false;
  // An explicit provider override must be buildable; unknown values → false.
  const override = process.env.SPENCARE_MANAGED_AI_PROVIDER?.trim();
  if (override && override !== "subq" && !(IMPLEMENTED_PROVIDERS as readonly string[]).includes(override)) return false;
  return true;
}
