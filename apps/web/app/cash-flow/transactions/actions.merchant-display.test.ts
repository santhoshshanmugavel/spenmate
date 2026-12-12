import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPrivateMerchantAction, getMerchantForTransactionAction } from "./actions";
import { buildMerchantById, displaysFromRows } from "@/lib/merchant-display";

const { getUser, getTransaction, createMerchant, client, serviceClient } = vi.hoisted(() => ({
  getUser: vi.fn(),
  getTransaction: vi.fn(),
  createMerchant: vi.fn(),
  client: { auth: { getUser: vi.fn() } },
  serviceClient: {},
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createServerSupabaseClient: async () => ({ ...client, auth: { getUser } }) }));
vi.mock("@/lib/supabase/service", () => ({ createServiceRoleSupabaseClient: () => serviceClient }));
vi.mock("@/lib/merchant-display", () => ({ buildMerchantById: vi.fn(), displaysFromRows: vi.fn() }));
vi.mock("@spencare/domain-infra", async (original) => ({ ...await original<Record<string, unknown>>(), getTransaction }));
vi.mock("@spencare/domain-application", async (original) => ({ ...await original<Record<string, unknown>>(), createMerchant }));

beforeEach(() => {
  vi.clearAllMocks();
  getUser.mockResolvedValue({ data: { user: { id: "owner", email: "owner@example.com" } } });
});

describe("transaction merchant display action", () => {
  it("uses the shared logo pipeline when creating a merchant from the form", async () => {
    const merchant = { id: "new", canonical_name: "New shop", website_domain: "example.com", logo_asset_id: null };
    vi.mocked(createMerchant).mockResolvedValue(merchant as never);
    vi.mocked(displaysFromRows).mockResolvedValue(new Map([["new", { canonical_name: "New shop", logo_url: "https://example.com/logo.png" }]]));
    expect(await createPrivateMerchantAction("New shop", "example.com")).toEqual({ id: "new", canonical_name: "New shop", logo_url: "https://example.com/logo.png" });
    expect(displaysFromRows).toHaveBeenCalledWith(serviceClient, [merchant]);
  });

  it("uses the shared pipeline for historical unlinked transactions", async () => {
    const transaction = { id: "historical", merchant: "DISTRICT", merchant_identity_id: null };
    const display = { canonical_name: "District", logo_url: "https://example.com/district.png" };
    vi.mocked(getTransaction).mockResolvedValue(transaction as never);
    vi.mocked(buildMerchantById).mockResolvedValue({ historical: display });
    expect(await getMerchantForTransactionAction("historical")).toEqual(display);
    expect(getTransaction).toHaveBeenCalledWith(expect.anything(), "owner", "historical");
    expect(buildMerchantById).toHaveBeenCalledWith(expect.anything(), serviceClient, "owner", [transaction]);
  });

  it("does not resolve an inaccessible or deleted transaction", async () => {
    vi.mocked(getTransaction).mockResolvedValue(null);
    expect(await getMerchantForTransactionAction("someone-elses-transaction")).toBeNull();
    expect(buildMerchantById).not.toHaveBeenCalled();
  });

  it("requires a verified session before accessing transactions or logo assets", async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    await expect(getMerchantForTransactionAction("tx")).rejects.toThrow("Not authenticated");
    expect(getTransaction).not.toHaveBeenCalled();
    expect(buildMerchantById).not.toHaveBeenCalled();
  });
});
