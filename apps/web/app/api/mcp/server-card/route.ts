/**
 * MCP Server Card — canonical location per SEP-2127 (Final, Oct 2026).
 *
 * SEP-2127 reserves `GET <streamable-http-url>/server-card` as the recommended
 * location for a server card. The MCP endpoint is at /api/mcp, so the
 * canonical card lives here at /api/mcp/server-card.
 *
 * Clients find this URL through an AI Catalog entry at
 * /.well-known/ai-catalog.json (AI Catalog v0.9 RC).
 *
 * Wire format: modelcontextprotocol/ext-server-card schema.ts (snapshot
 * 526201bb, referenced by SEP-2127 chartering document).
 *
 * Key invariants from the spec:
 * - name MUST be reverse-DNS format with exactly one forward slash
 * - description max 100 characters
 * - capabilities/tools/resources/prompts are intentionally EXCLUDED
 *   (SEP-2127 "Why Exclude Primitives?" — static document cannot reliably
 *   represent dynamic per-user tool lists)
 * - Content-Type: application/mcp-server-card+json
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
