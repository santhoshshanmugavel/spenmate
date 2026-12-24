import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockExtract, mockCreateServiceClient } = vi.hoisted(() => ({
  mockExtract: vi.fn(),
  mockCreateServiceClient: vi.fn(),
}));

// Synchronous inline factory avoids loading the full @spencare/ai graph
// (including @google/genai and @anthropic-ai/sdk) via importOriginal(), which
// takes ~2 s and intermittently exceeds Vitest's 5 s default timeout under
// parallel-suite load. The route and test share the same mock registry, so
// instanceof checks for the inlined error classes work correctly.
vi.mock("@spencare/ai", () => {
  class ReceiptExtractionBlockedError extends Error {
    constructor() {
      super(
        "This document can’t be sent for extraction because it contains something that looks like a credential or secret. Remove it and try again.",
      );
      this.name = "ReceiptExtractionBlockedError";
    }
  }
  class ReceiptExtractionCapabilityError extends Error {
    constructor(provider: string) {
      super(`Receipt extraction is not yet supported for provider '${provider}'.`);
      this.name = "ReceiptExtractionCapabilityError";
    }
  }
  class NoProviderConfiguredError extends Error {
    constructor(message = "Connect an AI provider in Settings to start using Spensa.") {
      super(message);
      this.name = "NoProviderConfiguredError";
    }
  }
  class DailyQuotaExhaustedError extends Error {
    readonly quota: unknown;
    constructor(quota: unknown) {
      super("Daily limit reached.");
      this.name = "DailyQuotaExhaustedError";
      this.quota = quota;
    }
  }
  return {
    extractReceiptFromImage: mockExtract,
    ReceiptExtractionBlockedError,
    ReceiptExtractionCapabilityError,
    NoProviderConfiguredError,
    DailyQuotaExhaustedError,
  };
});

vi.mock("@/lib/supabase/server", () => ({
  createServerSupabaseClient: vi.fn(async () => ({ auth: { getUser: async () => ({ data: { user: { id: "u1", email: "a@test.local" } } }) } })),
}));

vi.mock("@/lib/supabase/service", () => ({ createServiceRoleSupabaseClient: mockCreateServiceClient }));

const ATTACHMENT = { id: "att-1", user_id: "u1", storage_path: "receipts/a.pdf", mime_type: "application/pdf", status: "uploaded" };
const updateEq = vi.fn(async () => ({ error: null }));
const update = vi.fn(() => ({ eq: updateEq }));

beforeEach(() => {
  vi.resetAllMocks();
  mockCreateServiceClient.mockReturnValue({
    from: () => ({
      select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: ATTACHMENT, error: null }) }) }) }),
      update,
    }),
    storage: { from: () => ({ download: async () => ({ data: new Blob([new Uint8Array(8)]), error: null }) }) },
  });
});

function post(body: unknown = { attachmentId: "att-1" }) {
  return new Request("http://localhost/api/spensa/extract-receipt", { method: "POST", body: JSON.stringify(body) });
}

describe("POST /api/spensa/extract-receipt", () => {
  it("maps a blocked extraction to 422, marks the attachment failed, and never echoes the secret", async () => {
    const { ReceiptExtractionBlockedError } = await import("@spencare/ai");
    const error = new ReceiptExtractionBlockedError();
    mockExtract.mockRejectedValue(error);
    const { POST } = await import("./route.js");

    const response = await POST(post() as never);
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: error.message });
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ status: "failed" }));
    expect(JSON.stringify(error.message)).not.toMatch(/\d{3,}/);
  });

  it("returns 200 and stores the extraction on success", async () => {
    mockExtract.mockResolvedValue({ documentKind: "receipt", items: [] });
    const { POST } = await import("./route.js");
    const response = await POST(post() as never);
    expect(response.status).toBe(200);
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ status: "ready" }));
  });

  it("rejects a request without an attachmentId", async () => {
    const { POST } = await import("./route.js");
    const response = await POST(post({}) as never);
    expect(response.status).toBe(400);
  });
});
