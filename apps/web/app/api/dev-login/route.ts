import { NextResponse, type NextRequest } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { safeRedirectTarget } from "@/lib/supabase/middleware";

// DEV-ONLY: removed before any production deployment.
export async function GET(request: NextRequest) {
  if (process.env.NODE_ENV === "production") {
    return new NextResponse("Not found", { status: 404 });
  }

  const { searchParams, origin } = request.nextUrl;
  const email = searchParams.get("email") ?? "";
  const password = searchParams.get("password") ?? "";
  const redirectTo = safeRedirectTarget(searchParams.get("redirect")) ?? "/home";

  if (!email || !password) {
    return new NextResponse("email and password required", { status: 400 });
  }

  const supabase = await createServerSupabaseClient();
  const { error } = await supabase.auth.signInWithPassword({ email, password });

  if (error) {
    return new NextResponse(`Auth failed: ${error.message}`, { status: 401 });
  }

  return NextResponse.redirect(`${origin}${redirectTo}`);
}
