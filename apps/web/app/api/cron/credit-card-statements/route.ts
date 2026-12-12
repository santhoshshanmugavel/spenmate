import { NextResponse } from "next/server";
import {
  materializeCreditCardStatements,
  type AuthContext,
} from "@spencare/domain-application";
import { createServiceRoleClient, type TypedSupabaseClient } from "@spencare/domain-infra";

export const dynamic = "force-dynamic";

function isAuthorized(request: Request): boolean {
  const authorization = request.headers.get("authorization");
  const cronSecret = process.env.CRON_SECRET;
  return !!cronSecret && authorization === `Bearer ${cronSecret}`;
}

function todayInIst(): string {
  return new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export async function GET(request: Request) {
  if (!isAuthorized(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const serviceClient = createServiceRoleClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
    ) as TypedSupabaseClient;
    const { data: cards, error } = await serviceClient
      .from("accounts")
      .select("id,user_id,created_at,statement_close_day,payment_due_day,due_date_relationship")
      .eq("type", "credit_card")
      .eq("is_archived", false)
      .not("payment_due_day", "is", null);
    if (error) throw error;

    const today = todayInIst();
    const ctxFor = (userId: string): AuthContext => ({
      userId,
      email: "",
      supabase: serviceClient,
      serviceRoleSupabase: serviceClient,
    });

    let draftsPrepared = 0;
    let cardsProcessed = 0;
    for (const card of cards ?? []) {
      const ctx = ctxFor(card.user_id);
      const account = {
        id: card.id,
        created_at: card.created_at,
        statement_close_day: card.statement_close_day,
        payment_due_day: card.payment_due_day,
        due_date_relationship: card.due_date_relationship as "same_month" | "following_month" | null,
      };
      draftsPrepared += await materializeCreditCardStatements(ctx, account, today);
      cardsProcessed++;
    }

    return NextResponse.json({ cardsProcessed, draftsPrepared });
  } catch {
    return NextResponse.json({ error: "Credit-card statement generation failed." }, { status: 500 });
  }
}
