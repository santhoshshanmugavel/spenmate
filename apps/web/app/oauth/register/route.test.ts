import { describe, it, expect, vi } from "vitest";
import { POST } from "./route";

vi.mock("@spencare/domain-application", () => ({
  registerOAuthClient: vi.fn().mockResolvedValue({
    ok: true,
    value: { clientId: "test-client", clientName: "Test", redirectUris: ["https://example.com/cb"] },
  }),
}));
vi.mock("@/lib/supabase/service", () => ({
  createServiceRoleSupabaseClient: vi.fn(() => ({})),
}));

function makeRequest(body: unknown): Request {
  return new Request("http://localhost/oauth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("OAuth DCR redirect_uri validation", () => {
  it("accepts https redirect_uri", async () => {
    const res = await POST(makeRequest({ client_name: "Test", redirect_uris: ["https://example.com/cb"] }));
    expect(res.status).toBe(201);
  });

  it("accepts http://localhost redirect_uri", async () => {
    const res = await POST(makeRequest({ client_name: "Test", redirect_uris: ["http://localhost:8080/cb"] }));
    expect(res.status).toBe(201);
  });

  it("rejects javascript: scheme", async () => {
    const res = await POST(makeRequest({ client_name: "Test", redirect_uris: ["javascript:alert(1)"] }));
    expect(res.status).toBe(400);
    const body = await res.json() as { error: string };
    expect(body.error).toBe("invalid_redirect_uri");
  });

  it("rejects data: scheme", async () => {
    const res = await POST(makeRequest({ client_name: "Test", redirect_uris: ["data:text/html,<h1>hi</h1>"] }));
    expect(res.status).toBe(400);
    const body = await res.json() as { error: string };
    expect(body.error).toBe("invalid_redirect_uri");
  });

  it("rejects plain http (non-localhost)", async () => {
    const res = await POST(makeRequest({ client_name: "Test", redirect_uris: ["http://evil.com/steal"] }));
    expect(res.status).toBe(400);
    const body = await res.json() as { error: string };
    expect(body.error).toBe("invalid_redirect_uri");
  });

  it("rejects malformed URL", async () => {
    const res = await POST(makeRequest({ client_name: "Test", redirect_uris: ["not a url"] }));
    expect(res.status).toBe(400);
  });
});
