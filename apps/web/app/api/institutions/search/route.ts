import { NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { searchInstitutions, buildInstitutionLogoUrl, type InstitutionEntry } from "@spencare/domain-core";
import { isValidDomain } from "../../../../lib/logo-dev-merchant-matcher";

export const dynamic = "force-dynamic";

export type InstitutionResult = {
  id: string;
  name: string;
  country: string;
  type: string;
  logoUrl: string | null;
  logoDomain: string | null;
  /** true = from curated catalogue; false = Logo.dev live result */
  verified: boolean;
};

function cdnLogoUrl(domain: string, cdnKey: string | undefined): string | null {
  if (!cdnKey || !domain) return null;
  return `https://img.logo.dev/${encodeURIComponent(domain)}?token=${cdnKey}&format=png&size=128&fallback=404`;
}

/** Calls Logo.dev API and returns unverified institution results not already in catalogue. */
async function fetchLogoDevInstitutions(
  q: string,
  existingIds: Set<string>,
  limit: number,
): Promise<InstitutionResult[]> {
  const logoDevApiKey = process.env.LOGO_DEV_API_KEY;
  const cdnKey = process.env.LOGO_DEV_PUBLISHABLE_KEY;
  if (!logoDevApiKey || q.trim().length < 2) return [];
  try {
    const url = `https://api.logo.dev/v2/search?q=${encodeURIComponent(q)}&method=typeahead&limit=${limit + 2}`;
    const resp = await fetch(url, {
      headers: { Authorization: `Bearer ${logoDevApiKey}` },
      next: { revalidate: 60 },
    });
    if (!resp.ok) return [];
    const json = await resp.json() as { data?: Array<{ name: string; domain: string }> };
    return (json.data ?? [])
      .filter(item => isValidDomain(item.domain) && !existingIds.has(`logodev:${item.domain}`))
      .slice(0, limit)
      .map(item => ({
        id: `logodev:${item.domain}`,
        name: item.name,
        country: "XX",
        type: "other",
        logoUrl: cdnLogoUrl(item.domain, cdnKey),
        logoDomain: item.domain,
        verified: false,
      }));
  } catch { return []; }
}

export async function GET(request: Request) {
  // Auth check — same pattern as /api/merchants/search
  const supabase = await createServerSupabaseClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const q = searchParams.get("q") ?? "";
  const rawLimit = parseInt(searchParams.get("limit") ?? "8", 10);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 && rawLimit <= 20 ? rawLimit : 8;
  const country = searchParams.get("country") ?? undefined;

  if (q.trim().length < 1) {
    return NextResponse.json({ results: [] });
  }

  const cdnKey = process.env.LOGO_DEV_PUBLISHABLE_KEY;

  // Tier 1: curated catalogue
  const catalogueEntries = searchInstitutions(q, { limit, country });
  const catalogueResults: InstitutionResult[] = catalogueEntries.map(entry => ({
    id: entry.id,
    name: entry.name,
    country: entry.country,
    type: entry.type,
    logoUrl: buildInstitutionLogoUrl(entry.logoDomain, cdnKey),
    logoDomain: entry.logoDomain,
    verified: true,
  }));

  // Tier 2: Logo.dev live API — only when catalogue returns fewer than limit
  const catalogueIds = new Set(catalogueResults.map(r => r.id));
  const remaining = limit - catalogueResults.length;
  const logoDevResults = remaining > 0
    ? await fetchLogoDevInstitutions(q, catalogueIds, remaining)
    : [];

  const results = [...catalogueResults, ...logoDevResults];
  return NextResponse.json({ results });
}
