/**
 * MCP Manifest endpoint (SEP-1960, RFC 8615).
 *
 * Enumerates the Spenmate MCP server endpoint and its authentication
 * requirements so any MCP-aware client (Claude Desktop, Cursor, Windsurf,
 * Codex, IDE extensions) can auto-configure without the user pasting a URL.
 *
 * Authentication is advertised via the authorization_server pointer; the
 * actual OAuth discovery document lives at /.well-known/oauth-authorization-
 * server and /.well-known/oauth-protected-resource (already implemented,
 * already serving 200).
 *
 * SEP-1960 requires: Content-Type application/json, X-Content-Type-Options
 * nosniff, Cache-Control, and CORS Access-Control-Allow-Origin.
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
