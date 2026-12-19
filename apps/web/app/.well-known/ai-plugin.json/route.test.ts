import { describe, expect, it } from "vitest";
import { GET, OPTIONS } from "./route";

describe("ai-plugin.json manifest", () => {
  it("returns 200 with correct content-type", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
  });

  it("includes required display fields", async () => {
    const res = await GET();
    const body = await res.json();
    expect(body.schema_version).toBe("v1");
    expect(body.name_for_human).toBe("Spenmate");
    expect(body.name_for_model).toBe("spenmate");
    expect(body.description_for_human).toBeTruthy();
    expect(body.description_for_model).toBeTruthy();
    expect(body.logo_url).toBe("https://app.spenmate.com/images/brand/icon-512.png");
    expect(body.contact_email).toBe("hello@santhoshdesign.com");
    expect(body.legal_info_url).toBe("https://spenmate.com/terms");
  });

  it("does not include api or auth sections", async () => {
    const res = await GET();
    const body = await res.json();
    expect(body).not.toHaveProperty("api");
    expect(body).not.toHaveProperty("auth");
  });

  it("sets CORS and cache headers", async () => {
    const res = await GET();
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("cache-control")).toContain("public");
  });

  it("OPTIONS returns 204", async () => {
    const res = OPTIONS();
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });
});
