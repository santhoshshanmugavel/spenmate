import { NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";
import { searchMerchants } from "@spencare/domain-application";
import { getMerchantLogoSignedUrl } from "@spencare/domain-infra";
import { logoDevCandidateMatches } from "../../../../lib/logo-dev-merchant-matcher";

export const dynamic = "force-dynamic";

function cdnLogoUrl(domain: string, cdnKey: string): string {
  return `https://img.logo.dev/${encodeURIComponent(domain)}?token=${cdnKey}&format=png&size=128&fallback=404`;
}

type MerchantResult = {
  id: string;
  canonical_name: string;
  entity_type: string;
  verification_status: string;
  logo_url: string | null;
  website_domain: string | null;
};

async function fetchLogoDevCandidates(
  q: string,
  limit: number,
  cdnKey: string | undefined,
): Promise<MerchantResult[]> {
  const logoDevApiKey = process.env.LOGO_DEV_API_KEY;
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
      .filter(item => logoDevCandidateMatches(q, item.name, item.domain))
      .map(item => ({
        id: `logodev:${item.domain}`,
        canonical_name: item.name,
        entity_type: "business",
        verification_status: "unverified",
        logo_url: cdnKey ? cdnLogoUrl(item.domain, cdnKey) : null,
        website_domain: item.domain,
      }));
  } catch { return []; }
}

export async function GET(request: Request) {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const q = searchParams.get("q") ?? "";
  const rawLimit = parseInt(searchParams.get("limit") ?? "10", 10);
  const limit = isNaN(rawLimit) ? 10 : Math.min(rawLimit, 10);

  if (!q.trim()) return NextResponse.json({ merchants: [] });

  const cdnKey = process.env.LOGO_DEV_PUBLISHABLE_KEY;
  const serviceClient = createServiceRoleSupabaseClient();

  // Both sources run in parallel regardless of which yields more results.
  const [rows, logoDevCandidates] = await Promise.all([
    searchMerchants(supabase, user.id, q, limit),
    fetchLogoDevCandidates(q, limit, cdnKey),
  ]);

  // Generate signed URLs only for merchants that already have a cached logo asset.
  const dbMerchants = await Promise.all(
    rows.map(async (m) => {
      let logo_url: string | null = null;
      if (m.logo_asset_id) {
        logo_url = await getMerchantLogoSignedUrl(serviceClient, `${m.id}/logo_dev.png`).catch(() => null);
      }
      if (!logo_url && m.website_domain && cdnKey) {
        logo_url = cdnLogoUrl(m.website_domain, cdnKey);
      }
      return {
        id: m.id,
        canonical_name: m.canonical_name,
        entity_type: m.entity_type,
        verification_status: m.verification_status,
        logo_url,
        website_domain: m.website_domain ?? null,
      };
    }),
  );

  // Dedup Logo.dev candidates against DB results by domain and name slug.
  const dbDomains = new Set(dbMerchants.map(m => m.website_domain).filter(Boolean));
  const dbNameSlugs = new Set(
    dbMerchants.map(m => m.canonical_name.toLowerCase().replace(/[^a-z0-9]/g, "")),
  );
  const freshCandidates = logoDevCandidates.filter(c => {
    const slug = c.canonical_name.toLowerCase().replace(/[^a-z0-9]/g, "");
    return !dbDomains.has(c.website_domain) && !dbNameSlugs.has(slug);
  });

  // DB results rank first; Logo.dev candidates fill remaining slots up to limit.
  const remaining = Math.max(0, limit - dbMerchants.length);
  return NextResponse.json({ merchants: [...dbMerchants, ...freshCandidates.slice(0, remaining)] });
}
