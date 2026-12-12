import { describe, expect, it, vi } from "vitest";
import { getMerchantsByAliases } from "./merchantDisplayRepo.js";

describe("merchant display alias lookup", () => {
  it("batches exact aliases and scopes them to shared or owned identities", async () => {
    const chain = {
      select: vi.fn().mockReturnThis(),
      overlaps: vi.fn().mockReturnThis(),
      or: vi.fn().mockResolvedValue({ data: [{ id: "district" }], error: null }),
    };
    const client = { from: vi.fn().mockReturnValue(chain) };
    expect(await getMerchantsByAliases(client as never, "owner", ["district", "district by zomato"])).toEqual([{ id: "district" }]);
    expect(chain.overlaps).toHaveBeenCalledWith("aliases", ["district", "district by zomato"]);
    expect(chain.or).toHaveBeenCalledWith("user_id.is.null,user_id.eq.owner");
  });
  it("does not query for an empty batch", async () => {
    expect(await getMerchantsByAliases({} as never, "owner", [])).toEqual([]);
  });
  it("surfaces a database failure rather than returning another merchant", async () => {
    const chain = { select: vi.fn().mockReturnThis(), overlaps: vi.fn().mockReturnThis(), or: vi.fn().mockResolvedValue({ data: null, error: new Error("unavailable") }) };
    await expect(getMerchantsByAliases({ from: () => chain } as never, "owner", ["district"])).rejects.toThrow("unavailable");
  });
});
