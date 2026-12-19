/**
 * MCP Server Card endpoint (SEP-1649).
 *
 * Provides rich human-readable metadata about the Spenmate MCP server so
 * IDE extensions and AI clients can display a meaningful name, description,
 * and homepage when suggesting or configuring the connector — no manual copy-
 * paste required.
 *
 * The serverInfo.name here is the display name ("Spenmate"); it is distinct
 * from the MCP protocol initialize identifier ("spencare") which is preserved
 * unchanged to avoid breaking existing sessions.
 *
 * Origin is derived from the incoming request so the transport URL and auth
 * discovery pointer are correct on any host (localhost, staging, production).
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
      $schema: "https://modelcontextprotocol.io/schemas/server-card/v1.0",
      version: "1.0",
      protocolVersion: "2025-11-25",
      serverInfo: {
        name: "Spenmate",
        version: "1.0.0",
        description:
          "Personal finance management — track income and expenses, manage accounts and budgets, monitor savings goals, review upcoming bills, and get AI-powered insights through Spensa.",
        homepage: "https://spenmate.com",
      },
      transport: {
        type: "streamable-http",
        url: `${origin}/api/mcp`,
      },
      capabilities: {
        tools: true,
        resources: false,
        prompts: false,
      },
      auth: {
        type: "oauth2",
        discovery: `${origin}/.well-known/oauth-authorization-server`,
      },
      icon: `${origin}/images/brand/icon-512.png`,
      privacyPolicyUrl: "https://spenmate.com/privacy",
      termsOfServiceUrl: "https://spenmate.com/terms",
      supportContact: "hello@santhoshdesign.com",
    }),
    { status: 200, headers: HEADERS },
  );
}
