/**
 * MCP Server Card — backward-compatibility path for domain-level scanners.
 *
 * This path (/.well-known/mcp/server-card.json) originates from SEP-1649,
 * which closed on 26 January 2026 when the work moved to SEP-2127. The
 * SEP-2127 canonical location is /api/mcp/server-card (GET
 * <streamable-http-url>/server-card). Clients SHOULD discover the canonical
 * card via /.well-known/ai-catalog.json.
 *
 * This endpoint is kept because a number of agent-readiness scanners
 * (including Cloudflare's) still probe /.well-known/mcp/server-card.json
 * as a known fallback path and report "not found" if it is absent. Serving
 * the same card here is a low-cost compatibility measure; it does not change
 * the canonical location.
 *
 * Wire format and invariants: same as /api/mcp/server-card — see that
 * route's doc comment for the SEP-2127 schema requirements.
 */

const HEADERS = {
  "Content-Type": "application/mcp-server-card+json",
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
      $schema:
        "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
      name: "com.spenmate/spenmate",
      version: "1.0.0",
      description: "Personal finance: track spending, budgets, goals and bills with AI insights.",
      title: "Spenmate",
      websiteUrl: "https://spenmate.com",
      icons: [
        {
          src: `${origin}/images/brand/icon-512.png`,
          mimeType: "image/png",
          sizes: ["512x512"],
        },
      ],
      remotes: [
        {
          type: "streamable-http",
          url: `${origin}/api/mcp`,
          supportedProtocolVersions: ["2025-11-25", "2025-06-18", "2025-03-26"],
        },
      ],
    }),
    { status: 200, headers: HEADERS },
  );
}
