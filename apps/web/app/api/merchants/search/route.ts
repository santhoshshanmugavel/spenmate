import { NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";
import { searchMerchants } from "@spencare/domain-application";
import { getMerchantLogoSignedUrl } from "@spencare/domain-infra";

export const dynamic = "force-dynamic";

function cdnLogoUrl(domain: string, cdnKey: string): string {
  return `https://img.logo.dev/${encodeURIComponent(domain)}?token=${cdnKey}&format=png&size=128&fallback=404`;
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

  const rows = await searchMerchants(supabase, user.id, q, limit);

  // Generate signed URLs only for merchants that already have a cached logo asset.
  const cdnKey = process.env.LOGO_DEV_PUBLISHABLE_KEY;
  const serviceClient = createServiceRoleSupabaseClient();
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

  // Fill remaining slots from Logo.dev Search API (typeahead).
  // Uses sk_ key server-side only. Deduplicates against DB results.
  const remaining = limit - dbMerchants.length;
  const logoDevApiKey = process.env.LOGO_DEV_API_KEY;
  const candidates: typeof dbMerchants = [];
  if (remaining > 0 && q.trim().length >= 2 && logoDevApiKey) {
    try {
      const url = `https://api.logo.dev/v2/search?q=${encodeURIComponent(q)}&method=typeahead&limit=${remaining + 2}`;
      const resp = await fetch(url, {
        headers: { Authorization: `Bearer ${logoDevApiKey}` },
        next: { revalidate: 60 },
      });
      if (resp.ok) {
        const json = await resp.json() as { data?: Array<{ name: string; domain: string }> };
        const dbDomains = new Set(dbMerchants.map(m => m.website_domain).filter(Boolean));
        // Dedup by both domain AND normalized name to prevent same brand appearing twice
        const dbNameSlugs = new Set(
          dbMerchants.map(m => m.canonical_name.toLowerCase().replace(/[^a-z0-9]/g, "")),
        );
        for (const item of json.data ?? []) {
          if (candidates.length >= remaining) break;
          const itemSlug = item.name.toLowerCase().replace(/[^a-z0-9]/g, "");
          if (dbDomains.has(item.domain) || dbNameSlugs.has(itemSlug)) continue;
          candidates.push({
            id: `logodev:${item.domain}`,
            canonical_name: item.name,
            entity_type: "business",
            verification_status: "unverified",
            logo_url: cdnKey ? cdnLogoUrl(item.domain, cdnKey) : null,
            website_domain: item.domain,
          });
        }
      }
      // 429 / other non-ok: degrade gracefully — DB results still returned
    } catch { /* network error — DB results still returned */ }
  }

  return NextResponse.json({ merchants: [...dbMerchants, ...candidates] });
}
