import { NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";
import { searchMerchants } from "@spencare/domain-application";
import { getMerchantLogoSignedUrl } from "@spencare/domain-infra";

export const dynamic = "force-dynamic";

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
  // Never fetches from Logo.dev during autocomplete — cache-first only.
  const cdnKey = process.env.LOGO_DEV_PUBLISHABLE_KEY;
  const serviceClient = createServiceRoleSupabaseClient();
  const merchants = await Promise.all(
    rows.map(async (m) => {
      let logo_url: string | null = null;
      if (m.logo_asset_id) {
        logo_url = await getMerchantLogoSignedUrl(serviceClient, `${m.id}/logo_dev.png`).catch(() => null);
      }
      if (!logo_url && m.website_domain && cdnKey) {
        logo_url = `https://img.logo.dev/${encodeURIComponent(m.website_domain)}?token=${cdnKey}&format=png&size=128&fallback=404`;
      }
      return {
        id: m.id,
        canonical_name: m.canonical_name,
        entity_type: m.entity_type,
        verification_status: m.verification_status,
        logo_url,
      };
    }),
  );

  return NextResponse.json({ merchants });
}
