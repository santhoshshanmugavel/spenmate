import { describe, expect, it } from "vitest";
import { GET, OPTIONS } from "./route";

describe("/.well-known/mcp (SEP-1960 manifest)", () => {
  const req = new Request("https://app.spenmate.com/.well-known/mcp");

  it("returns 200 with application/json", async () => {
    const res = GET(req);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
  });

  it("contains mcp_version and endpoints array", async () => {
    const body = await GET(req).json();
    expect(body.mcp_version).toBe("2025-11-25");
    expect(Array.isArray(body.endpoints)).toBe(true);
    expect(body.endpoints.length).toBeGreaterThan(0);
  });

  it("endpoint points to /api/mcp with streamable-http transport", async () => {
    const body = await GET(req).json();
    const ep = body.endpoints[0];
    expect(ep.url).toBe("https://app.spenmate.com/api/mcp");
    expect(ep.transport).toBe("streamable-http");
  });

  it("advertises oauth2 auth with authorization_server pointer", async () => {
    const body = await GET(req).json();
    const ep = body.endpoints[0];
    expect(ep.auth.type).toBe("oauth2");
    expect(ep.auth.authorization_server).toContain("oauth-authorization-server");
  });

  it("sets CORS, nosniff, and cache headers", () => {
    const res = GET(req);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toContain("public");
  });

  it("OPTIONS returns 204", () => {
    const res = OPTIONS();
    expect(res.status).toBe(204);
  });
});
