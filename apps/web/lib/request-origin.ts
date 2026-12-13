import { headers } from "next/headers";

/**
 * The current request's origin, shared by Google Sign-In redirects and
 * origin-aware settings/API displays rather than duplicated per caller.
 */
export async function requestOrigin(): Promise<string> {
  const h = await headers();
  const proto = h.get("x-forwarded-proto") ?? "http";
  const host = h.get("host");
  return `${proto}://${host}`;
}
