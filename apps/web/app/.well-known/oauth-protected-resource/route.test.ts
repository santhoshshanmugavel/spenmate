import { describe, expect, it } from "vitest";
import { GET } from "./route";

describe("OAuth protected-resource metadata", () => {
  it("describes /api/mcp and its authorization server from the request origin", async () => {
    const response = await GET(
      new Request("https://app.spenmate.com/.well-known/oauth-protected-resource"),
    );
    await expect(response.json()).resolves.toMatchObject({
      resource: "https://app.spenmate.com/api/mcp",
      authorization_servers: ["https://app.spenmate.com"],
    });
  });
});
