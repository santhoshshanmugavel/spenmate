/**
 * MCP manifest endpoint — based on the closed SEP-1960 draft.
 *
 * SEP-1960 was filed 11 December 2025 and closed 12 December 2025. Its
 * mcp_version + endpoints JSON shape was never merged into the MCP
 * specification. The endpoint is kept because several MCP clients
 * (Cursor, some IDE extensions) probe /.well-known/mcp and report
 * "server not found" if it returns 404. Serving a manifest here is a
 * low-cost compatibility measure.
 *
 * The authoritative discovery mechanism for MCP Server Cards (SEP-2127,
 * Final Oct 2026) is /.well-known/ai-catalog.json, which points to the
 * canonical server card at /api/mcp/server-card.
 *
 * SEP-2351 (merged March 2026) is the only .well-known path that merged
 * into the MCP spec: it clarifies that OAuth authorization server metadata
 * uses the standard RFC 8414 /.well-known/oauth-authorization-server path,
 * which is already served correctly on this host.
 */

const HEADERS = {
  "Content-Type": "application/json",
  "Access-Control-Allow-Origin": "*",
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
      mcp_version: "2025-11-25",
      endpoints: [
        {
          url: `${origin}/api/mcp`,
          transport: "streamable-http",
          capabilities: ["tools"],
          auth: {
            type: "oauth2",
            authorization_server: `${origin}/.well-known/oauth-authorization-server`,
          },
        },
      ],
    }),
    { status: 200, headers: HEADERS },
  );
}
