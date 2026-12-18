import { describe, expect, it, vi } from "vitest";
import { isPrivacyModeEnabled } from "./privacy-mode";

function makeClient(profile: { data: unknown; error: unknown }) {
  const maybeSingle = vi.fn().mockResolvedValue(profile);
  const eq = vi.fn(() => ({ maybeSingle }));
  const select = vi.fn(() => ({ eq }));
  const from = vi.fn(() => ({ select }));
  return { client: { from } as never, from, select, eq, maybeSingle };
}

describe("isPrivacyModeEnabled", () => {
  it("queries the canonical profile column scoped to the user", async () => {
    const { client, from, select, eq } = makeClient({ data: { privacy_mode_enabled: false }, error: null });
    await isPrivacyModeEnabled(client, "user-1");
    expect(from).toHaveBeenCalledWith("profiles");
    expect(select).toHaveBeenCalledWith("privacy_mode_enabled");
    expect(eq).toHaveBeenCalledWith("user_id", "user-1");
  });

  it("returns true only when the flag is explicitly true", async () => {
    const enabled = makeClient({ data: { privacy_mode_enabled: true }, error: null });
    expect(await isPrivacyModeEnabled(enabled.client, "user-1")).toBe(true);
  });

  it("returns false only when the flag is explicitly false", async () => {
    const disabled = makeClient({ data: { privacy_mode_enabled: false }, error: null });
    expect(await isPrivacyModeEnabled(disabled.client, "user-1")).toBe(false);
  });

  it.each([
    ["query error", { data: null, error: { message: "boom" } }],
    ["missing profile", { data: null, error: null }],
    ["null flag", { data: { privacy_mode_enabled: null }, error: null }],
    ["undefined flag", { data: {}, error: null }],
    ["non-boolean flag", { data: { privacy_mode_enabled: "false" }, error: null }],
  ])("fails closed on %s", async (_label, profile) => {
    const { client } = makeClient(profile);
    expect(await isPrivacyModeEnabled(client, "user-1")).toBe(true);
  });
});
