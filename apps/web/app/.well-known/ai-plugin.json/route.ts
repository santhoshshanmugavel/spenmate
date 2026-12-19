/**
 * ChatGPT plugin manifest (ai-plugin.json) — provides display metadata for
 * the Spenmate connector in ChatGPT's plugin/connector listing.
 *
 * ChatGPT reads this endpoint when it needs to populate the app-listing
 * card: name, description, logo, contact email, and legal URLs. It does
 * NOT affect the MCP connection itself, which uses the OAuth discovery
 * chain at /.well-known/oauth-authorization-server and
 * /.well-known/oauth-protected-resource.
 *
 * The `api` and `auth` sections are intentionally omitted: including them
 * would create an OpenAPI-style plugin declaration that conflicts with the
 * existing MCP connector. This endpoint supplies display metadata only.
 *
 * CORS is required: ChatGPT fetches this cross-origin.
 * Cache-Control: 1 h keeps the listing fresh without excessive refetching.
 */

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Cache-Control": "public, max-age=3600, stale-while-revalidate=86400",
} as const;

export function OPTIONS(): Response {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export function GET(): Response {
  return Response.json(
    {
      schema_version: "v1",
      name_for_human: "Spenmate",
      name_for_model: "spenmate",
      description_for_human:
        "Personal finance app — track spending, manage accounts, monitor budgets, work toward savings goals, and get AI-powered insights with Spensa.",
      description_for_model:
        "Spenmate is a personal finance management application. It supports: manual recording of income, expenses, and transfers across bank, cash, investment, and credit card accounts; budget planning and monitoring with spending thresholds; savings goal creation and contribution tracking; recurring bills and commitment management with an upcoming-payments view; and Safe-to-Spend and Net Worth calculations. Spensa, the in-app AI assistant, can answer questions about the user's financial data and propose write actions (such as adding a transaction or creating a goal) which the user must confirm in the app before they are applied — Spensa never executes changes automatically. All financial data belongs to the authenticated user and is never shared.",
      logo_url: "https://app.spenmate.com/images/brand/icon-512.png",
      contact_email: "hello@santhoshdesign.com",
      legal_info_url: "https://spenmate.com/terms",
    },
    { headers: CORS_HEADERS },
  );
}
