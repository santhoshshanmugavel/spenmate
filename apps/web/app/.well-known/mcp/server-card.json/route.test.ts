import { describe, expect, it } from "vitest";
import { GET, OPTIONS } from "./route";

describe("/.well-known/mcp/server-card.json (SEP-1649)", () => {
  const req = new Request("https://app.spenmate.com/.well-known/mcp/server-card.json");

  it("returns 200 with application/json", () => {
    const res = GET(req);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
  });

  it("includes required serverInfo fields", async () => {
    const body = await GET(req).json();
    expect(body.serverInfo.name).toBe("Spenmate");
    expect(body.serverInfo.homepage).toBe("https://spenmate.com");
    expect(body.serverInfo.description).toBeTruthy();
    expect(body.serverInfo.version).toBeTruthy();
  });

  it("declares protocolVersion 2025-11-25", async () => {
    const body = await GET(req).json();
    expect(body.protocolVersion).toBe("2025-11-25");
  });

  it("transport points to /api/mcp as streamable-http", async () => {
    const body = await GET(req).json();
    expect(body.transport.url).toBe("https://app.spenmate.com/api/mcp");
    expect(body.transport.type).toBe("streamable-http");
  });

  it("capabilities marks tools true, resources and prompts false", async () => {
    const body = await GET(req).json();
    expect(body.capabilities.tools).toBe(true);
    expect(body.capabilities.resources).toBe(false);
    expect(body.capabilities.prompts).toBe(false);
  });

  it("includes icon, privacy, terms and support contact", async () => {
    const body = await GET(req).json();
    expect(body.icon).toContain("icon-512.png");
    expect(body.privacyPolicyUrl).toBe("https://spenmate.com/privacy");
    expect(body.termsOfServiceUrl).toBe("https://spenmate.com/terms");
    expect(body.supportContact).toBe("hello@santhoshdesign.com");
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
