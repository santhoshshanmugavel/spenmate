import { describe, expect, it } from "vitest";
import { GET, OPTIONS } from "./route";

describe("/.well-known/ai-catalog.json (AI Catalog v0.9)", () => {
  const req = new Request("https://app.spenmate.com/.well-known/ai-catalog.json");

  it("returns 200 with application/ai-catalog+json", () => {
    const res = GET(req);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/ai-catalog+json");
  });

  it("specVersion is 0.9", async () => {
    const body = await GET(req).json();
    expect(body.specVersion).toBe("0.9");
  });

  it("contains a Spenmate MCP server card entry", async () => {
    const body = await GET(req).json();
    expect(Array.isArray(body.entries)).toBe(true);
    const entry = body.entries.find(
      (e: { type: string }) => e.type === "application/mcp-server-card+json",
    );
    expect(entry).toBeDefined();
    expect(entry.identifier).toContain("spenmate");
    expect(entry.url).toBe("https://app.spenmate.com/api/mcp/server-card");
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
