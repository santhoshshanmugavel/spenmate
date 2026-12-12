import { beforeEach, describe, expect, it, vi } from "vitest";
import { getMerchant, getMerchantsByNormalizedNames, getMerchantsByAliases } from "@spencare/domain-infra";
import type { AuthContext } from "../types.js";
import { resolveCommitmentMerchant } from "./commitmentMerchant.js";

vi.mock("@spencare/domain-infra", () => ({
  getMerchant: vi.fn(),
  getMerchantsByNormalizedNames: vi.fn(),
  getMerchantsByAliases: vi.fn(),
}));
const ctx = { userId: "owner", supabase: {} } as AuthContext;
function merchant(id = "fibe", owner: string | null = null) {
  return { id, user_id: owner, canonical_name: "Fibe", normalized_name: "fibe",
    aliases: ["fibe loan emi"], verification_status: owner ? "user_confirmed" : "curated",
    website_domain: "fibe.in" };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getMerchantsByNormalizedNames).mockResolvedValue([]);
  vi.mocked(getMerchantsByAliases).mockResolvedValue([]);
});
describe("commitment merchant matching for proposals", () => {
  it("matches an exact confirmed alias", async () => {
    vi.mocked(getMerchantsByAliases).mockResolvedValue([merchant() as never]);
    expect(await resolveCommitmentMerchant(ctx, "Fibe Loan EMI")).toBe("fibe");
  });
  it("prefers the customer's confirmed merchant", async () => {
    vi.mocked(getMerchantsByAliases).mockResolvedValue([merchant() as never, merchant("private", "owner") as never]);
    expect(await resolveCommitmentMerchant(ctx, "Fibe Loan EMI")).toBe("private");
  });
  it("leaves multiple winning matches unresolved", async () => {
    vi.mocked(getMerchantsByAliases).mockResolvedValue([merchant() as never, merchant("other") as never]);
    expect(await resolveCommitmentMerchant(ctx, "Fibe Loan EMI")).toBeNull();
  });
  it("does not invent an identity for a generic name", async () => {
    expect(await resolveCommitmentMerchant(ctx, "Monthly rent")).toBeNull();
  });
  it("honors an explicit clear without name matching", async () => {
    expect(await resolveCommitmentMerchant(ctx, "Fibe Loan EMI", null)).toBeNull();
    expect(getMerchantsByAliases).not.toHaveBeenCalled();
  });
  it("rejects another customer's explicit merchant", async () => {
    vi.mocked(getMerchant).mockResolvedValue(merchant("foreign", "another-customer") as never);
    await expect(resolveCommitmentMerchant(ctx, "Fibe", "foreign")).rejects.toThrow("Merchant not found");
  });
});
