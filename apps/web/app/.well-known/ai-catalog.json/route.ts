/**
 * AI Catalog endpoint (AI Catalog spec v0.9 RC, published Nov 2026).
 *
 * This is the discovery mechanism required by SEP-2127 (MCP Server Cards,
 * Final Oct 2026). Clients performing domain-level MCP discovery SHOULD
 * fetch /.well-known/ai-catalog.json and follow the
 * application/mcp-server-card+json entries to find the server card.
 *
 * The canonical server card lives at /api/mcp/server-card (the SEP-2127
 * reserved location: <streamable-http-url>/server-card). The entry at
 * /.well-known/mcp/server-card.json is listed as a secondary URL for
 * backward compatibility with clients that probe the older SEP-1649 path.
 *
 * specVersion "0.9" per the AI Catalog v0.9 release candidate.
 * The final v1.0 spec will use "1.0"; update this field when v1.0 publishes.
 */

const HEADERS = {
  "Content-Type": "application/ai-catalog+json",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET",
  "Access-Control-Allow-Headers": "Content-Type",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "public, max-age=3600, stale-while-revalidate=86400",
} as const;

export function OPTIONS(): Response {
  return new Response(null, { status: 204, headers: HEADERS });
}

export function GET(request: Request): Response {
  const origin = new URL(request.url).origin;
  return new Response(
    JSON.stringify({
      specVersion: "0.9",
      entries: [
        {
          identifier: "urn:air:spenmate.com:spenmate:mcp",
          displayName: "Spenmate",
          type: "application/mcp-server-card+json",
          description:
            "Personal finance app — track spending, budgets, savings goals and bills with AI insights.",
          url: `${origin}/api/mcp/server-card`,
        },
      ],
    }),
    { status: 200, headers: HEADERS },
  );
}
