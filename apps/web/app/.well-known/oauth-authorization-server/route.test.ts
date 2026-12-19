import { describe, expect, it } from "vitest";
import { GET } from "./route";

describe("OAuth authorization-server metadata", () => {
  it("advertises the request origin as issuer and builds endpoints from it", async () => {
    const response = await GET(
      new Request("https://app.spenmate.com/.well-known/oauth-authorization-server"),
    );
    await expect(response.json()).resolves.toMatchObject({
      issuer: "https://app.spenmate.com",
      authorization_endpoint: "https://app.spenmate.com/oauth/authorize",
      token_endpoint: "https://app.spenmate.com/oauth/token",
      registration_endpoint: "https://app.spenmate.com/oauth/register",
    });
  });
});
