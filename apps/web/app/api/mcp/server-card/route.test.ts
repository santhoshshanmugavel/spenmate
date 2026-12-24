import { describe, expect, it } from "vitest";
import { GET, OPTIONS } from "./route";

describe("/api/mcp/server-card (SEP-2127 canonical)", () => {
  const req = new Request("https://app.spenmate.com/api/mcp/server-card");

  it("returns 200 with application/mcp-server-card+json", () => {
    const res = GET(req);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/mcp-server-card+json");
  });

  it("$schema points to the official SEP-2127 schema URL", async () => {
    const body = await GET(req).json();
    expect(body.$schema).toBe(
      "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
    );
  });

  it("name is in reverse-DNS format with exactly one slash", async () => {
    const body = await GET(req).json();
    expect(body.name).toBe("com.spenmate/spenmate");
    expect(body.name.split("/").length).toBe(2);
  });

  it("description is at most 100 characters", async () => {
    const body = await GET(req).json();
    expect(body.description.length).toBeLessThanOrEqual(100);
  });

  it("remotes contains the /api/mcp streamable-http endpoint", async () => {
    const body = await GET(req).json();
    expect(Array.isArray(body.remotes)).toBe(true);
    const remote = body.remotes[0];
    expect(remote.type).toBe("streamable-http");
    expect(remote.url).toBe("https://app.spenmate.com/api/mcp");
    expect(remote.supportedProtocolVersions).toContain("2025-11-25");
  });

  it("does not include capabilities, privacyPolicyUrl or auth (excluded per SEP-2127)", async () => {
    const body = await GET(req).json();
    expect(body).not.toHaveProperty("capabilities");
    expect(body).not.toHaveProperty("privacyPolicyUrl");
    expect(body).not.toHaveProperty("auth");
  });

  it("sets CORS, nosniff, and cache headers", () => {
    const res = GET(req);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toContain("public");
  });

  it("OPTIONS returns 204", () => {
    expect(OPTIONS().status).toBe(204);
  });
});
