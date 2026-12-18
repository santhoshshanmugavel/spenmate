import { beforeEach, describe, expect, it, vi } from "vitest";

const { extractReceiptFromImage } = vi.hoisted(() => ({ extractReceiptFromImage: vi.fn() }));

vi.mock("@/lib/supabase/server", () => ({ createServerSupabaseClient: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceRoleSupabaseClient: vi.fn() }));
vi.mock("@spencare/ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@spencare/ai")>()),
  extractReceiptFromImage,
}));

function makeRequest(body: unknown = { attachmentId: "att-1" }) {
  return new Request("http://localhost/api/spensa/extract-receipt", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }) as never;
}

function queryChain(result: { data?: unknown; error?: unknown }) {
  const builder: Record<string, unknown> = {};
  builder.select = vi.fn(() => builder);
  builder.eq = vi.fn(() => builder);
  builder.update = vi.fn(() => builder);
  builder.maybeSingle = vi.fn(async () => result);
  return builder;
}

interface SetupOptions {
  user?: { id: string; email: string } | null;
  attachment?: unknown;
  profile?: { privacy_mode_enabled: boolean } | null;
  profileError?: unknown;
  download?: { data?: unknown; error?: unknown };
}

async function setup(options: SetupOptions = {}) {
  const { createServerSupabaseClient } = await import("@/lib/supabase/server");
  const { createServiceRoleSupabaseClient } = await import("@/lib/supabase/service");

  const user = options.user === undefined ? { id: "u1", email: "a@b.com" } : options.user;
  const attachment = options.attachment === undefined
    ? { id: "att-1", user_id: "u1", storage_path: "receipts/r1.pdf", mime_type: "application/pdf", status: "ready" }
    : options.attachment;

  const attachmentChain = queryChain({ data: attachment });
  const profileChain = queryChain({ data: options.profile ?? null, error: options.profileError ?? null });

  vi.mocked(createServerSupabaseClient).mockResolvedValue({
    auth: { getUser: vi.fn(async () => ({ data: { user } })) },
    from: vi.fn((table: string) => {
      if (table === "profiles") return profileChain;
      throw new Error(`unexpected table ${table}`);
    }),
  } as never);

  vi.mocked(createServiceRoleSupabaseClient).mockReturnValue({
    from: vi.fn(() => attachmentChain),
    storage: {
      from: vi.fn(() => ({
        download: vi.fn(async () => options.download ?? { data: new Blob(["pdf-bytes"]), error: null }),
      })),
    },
  } as never);
}

async function importPost() {
  return (await import("./route.js")).POST;
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("POST /api/spensa/extract-receipt -- authentication and attachment", () => {
  it("returns 401 without a session", async () => {
    await setup({ user: null });
    const POST = await importPost();
    const res = await POST(makeRequest());
    expect(res.status).toBe(401);
  });

  it("returns 404 for an attachment that isn't the user's", async () => {
    await setup({ attachment: null });
    const POST = await importPost();
    const res = await POST(makeRequest());
    expect(res.status).toBe(404);
  });

  it("returns 415 for an unsupported document type", async () => {
    await setup({ attachment: { id: "att-1", user_id: "u1", storage_path: "x", mime_type: "text/plain", status: "ready" } });
    const POST = await importPost();
    const res = await POST(makeRequest());
    expect(res.status).toBe(415);
  });
});

describe("POST /api/spensa/extract-receipt -- Privacy Mode", () => {
  it("fails closed (503) when the profile can't be read", async () => {
    await setup({ profile: null, profileError: { message: "db down" } });
    const POST = await importPost();
    const res = await POST(makeRequest());
    expect(res.status).toBe(503);
    expect(extractReceiptFromImage).not.toHaveBeenCalled();
  });

  it("refuses (403) under Privacy Mode and never sends the document", async () => {
    await setup({ profile: { privacy_mode_enabled: true } });
    const POST = await importPost();
    const res = await POST(makeRequest());
    expect(res.status).toBe(403);
    expect(extractReceiptFromImage).not.toHaveBeenCalled();
  });
});

describe("POST /api/spensa/extract-receipt -- size and success", () => {
  it("returns 413 for an oversized document before reading or encoding it", async () => {
    const { PROVIDER_ATTACHMENT_MAX_RAW_BYTES } = await import("@spencare/ai");
    const oversized = { size: PROVIDER_ATTACHMENT_MAX_RAW_BYTES + 1, arrayBuffer: vi.fn() };
    await setup({ profile: { privacy_mode_enabled: false }, download: { data: oversized, error: null } });
    const POST = await importPost();
    const res = await POST(makeRequest());
    expect(res.status).toBe(413);
    expect(oversized.arrayBuffer).not.toHaveBeenCalled();
    expect(extractReceiptFromImage).not.toHaveBeenCalled();
  });

  it("extracts with the resolved Privacy Mode snapshot when allowed", async () => {
    await setup({ profile: { privacy_mode_enabled: false } });
    const extraction = { documentKind: "receipt", merchantName: "Shop", amountMinor: 4200, confidence: "high", items: [] };
    extractReceiptFromImage.mockResolvedValue(extraction);
    const POST = await importPost();
    const res = await POST(makeRequest());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ extraction, attachmentId: "att-1" });
    expect(extractReceiptFromImage).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "u1" }),
      expect.any(String),
      "application/pdf",
      { privacyModeEnabled: false },
    );
  });

  it("maps a typed boundary block to a generic 422 (no details echoed)", async () => {
    await setup({ profile: { privacy_mode_enabled: false } });
    const { ProviderBoundaryBlockedError } = await import("@spencare/ai");
    extractReceiptFromImage.mockRejectedValue(new ProviderBoundaryBlockedError("receipt_extraction", "limit_exceeded"));
    const POST = await importPost();
    const res = await POST(makeRequest());
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: "The document couldn't be processed safely." });
  });
});
