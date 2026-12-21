import { NextResponse, type NextRequest } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";
import { acceptGmailCandidate } from "@spencare/domain-application";

// DEV-ONLY: demonstrates the accept-candidate flow end-to-end.
export async function GET(request: NextRequest) {
  if (process.env.NODE_ENV === "production") {
    return new NextResponse("Not found", { status: 404 });
  }

  const { searchParams } = request.nextUrl;
  const candidateId = searchParams.get("candidateId") ?? "";
  const accountId = searchParams.get("accountId") ?? "";
  const categoryId = searchParams.get("categoryId") ?? "";
  const amountMinor = parseInt(searchParams.get("amountMinor") ?? "0", 10);
  const occurredAt = searchParams.get("occurredAt") ?? new Date().toISOString().slice(0, 10);

  if (!candidateId || !accountId) {
    return new NextResponse("candidateId and accountId required", { status: 400 });
  }

  const supabase = await createServerSupabaseClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return new NextResponse("Unauthorized", { status: 401 });

  const ctx = {
    userId: user.id,
    email: user.email ?? "",
    supabase,
    serviceRoleSupabase: createServiceRoleSupabaseClient(),
  };

  const result = await acceptGmailCandidate(ctx, {
    candidateId,
    accountId,
    categoryId,
    amountMinor,
    occurredAt,
    merchant: null,
    description: "Accepted via dev route",
  });

  return NextResponse.json(result);
}
