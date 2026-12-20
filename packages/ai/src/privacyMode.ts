/**
 * One explicit Privacy Mode policy-resolution contract (SEC-14 Pass 5).
 *
 * Rules (owner decisions, authoritative):
 *  - Fail closed: only an explicit `privacy_mode_enabled === false` disables
 *    protection. A missing, null, unreadable or partially selected profile is
 *    NEVER treated as "privacy off".
 *  - The policy is resolved once per request and carried as an explicit
 *    boolean through orchestration, context building, tools, retry, streaming
 *    and document extraction. There is no default that means "disabled".
 */

export interface PrivacyModePolicy {
  readonly enabled: boolean;
  /** Where the decision came from -- "unavailable" is always enabled. */
  readonly source: "profile" | "unavailable";
}

export function resolvePrivacyModePolicy(
  profile: { privacy_mode_enabled?: boolean | null } | null | undefined,
): PrivacyModePolicy {
  if (profile === null || profile === undefined) {
    return { enabled: true, source: "unavailable" };
  }
  return { enabled: profile.privacy_mode_enabled !== false, source: "profile" };
}
