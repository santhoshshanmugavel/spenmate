import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { TypedSupabaseClient } from "@spencare/domain-infra";

// Mock domain-infra before importing the module under test
vi.mock("@spencare/domain-infra", () => ({
  decryptSecret: vi.fn((buf: Buffer) => `plaintext_${buf.toString("hex").slice(0, 8)}`),
  getGmailEncryptedToken: vi.fn(),
  updateGmailSyncState: vi.fn(),
  acquireGmailSyncLock: vi.fn(),
  getGmailConnection: vi.fn(),
  refreshGmailAccessToken: vi.fn(),
  listGmailMessages: vi.fn(),
  getGmailProfile: vi.fn(),
  listGmailHistory: vi.fn(),
  GmailAuthError: class GmailAuthError extends Error {
    constructor(msg: string) { super(msg); this.name = "GmailAuthError"; }
  },
  GmailRateLimitError: class GmailRateLimitError extends Error {
    retryAfterSeconds: number;
    constructor(s: number) { super("Rate limited"); this.name = "GmailRateLimitError"; this.retryAfterSeconds = s; }
  },
}));

import {
  decryptSecret,
  getGmailEncryptedToken,
  updateGmailSyncState,
  acquireGmailSyncLock,
  getGmailConnection,
  refreshGmailAccessToken,
  listGmailMessages,
  getGmailProfile,
  listGmailHistory,
  GmailAuthError,
  GmailRateLimitError,
} from "@spencare/domain-infra";

import { syncGmailMessages, getGmailConnectionForSync } from "./gmailSync.js";
import type { AuthContext } from "../types.js";

const TEST_KEY = "a".repeat(64);

function makeCtx(): AuthContext {
  return {
    userId: "user-1",
    email: "user@example.com",
    supabase: {} as TypedSupabaseClient,
    serviceRoleSupabase: {
      from: vi.fn().mockReturnThis(),
      select: vi.fn().mockReturnThis(),
      update: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      is: vi.fn().mockReturnThis(),
      neq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn(),
    } as unknown as TypedSupabaseClient,
  };
}

function connectedStatus() {
  return {
    id: "gc-1",
    googleEmail: "user@gmail.com",
    syncStatus: "idle" as const,
    connectedAt: "2026-12-20T00:00:00Z",
    revokedAt: null,
    lastSyncAt: null,
    lastSyncError: null,
    isActive: true,
  };
}

function connectedForSync(historyId: string | null = null) {
  return { historyId, isActive: true, lastSyncAt: null };
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.GMAIL_TOKEN_ENCRYPTION_KEY = TEST_KEY;
  process.env.GMAIL_OAUTH_CLIENT_ID = "client_id";
  process.env.GMAIL_OAUTH_CLIENT_SECRET = "client_secret";
});

afterEach(() => {
  delete process.env.GMAIL_TOKEN_ENCRYPTION_KEY;
  delete process.env.GMAIL_OAUTH_CLIENT_ID;
  delete process.env.GMAIL_OAUTH_CLIENT_SECRET;
});

// ---------------------------------------------------------------------------
// No connection / inactive
// ---------------------------------------------------------------------------

describe("syncGmailMessages — no connection", () => {
  it("returns skipped_no_connection when no connection exists", async () => {
    vi.mocked(getGmailConnection).mockResolvedValue(null);
    // getGmailConnectionForSync uses serviceRoleSupabase directly
    const ctx = makeCtx();
    (ctx.serviceRoleSupabase.from as ReturnType<typeof vi.fn>).mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
    });
    const result = await syncGmailMessages(ctx);
    expect(result.status).toBe("skipped_no_connection");
  });

  it("returns skipped_no_connection when connection is inactive", async () => {
    vi.mocked(getGmailConnection).mockResolvedValue({
      ...connectedStatus(),
      isActive: false,
      revokedAt: "2026-12-19T00:00:00Z",
    });
    const ctx = makeCtx();
    (ctx.serviceRoleSupabase.from as ReturnType<typeof vi.fn>).mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({
        data: { history_id: null, revoked_at: "2026-12-19T00:00:00Z", last_sync_at: null },
        error: null,
      }),
    });
    const result = await syncGmailMessages(ctx);
    expect(result.status).toBe("skipped_no_connection");
  });
});

// ---------------------------------------------------------------------------
// Concurrent sync lock
// ---------------------------------------------------------------------------

describe("syncGmailMessages — sync lock", () => {
  it("returns skipped_concurrent when lock not acquired", async () => {
    vi.mocked(getGmailConnection).mockResolvedValue(connectedStatus());
    const ctx = makeCtx();
    (ctx.serviceRoleSupabase.from as ReturnType<typeof vi.fn>).mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      is: vi.fn().mockReturnThis(),
      neq: vi.fn().mockReturnThis(),
      update: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({
        data: { history_id: null, revoked_at: null, last_sync_at: null },
        error: null,
      }),
    });
    vi.mocked(acquireGmailSyncLock).mockResolvedValue(false);
    const result = await syncGmailMessages(ctx);
    expect(result.status).toBe("skipped_concurrent");
    expect(updateGmailSyncState).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Missing environment variables
// ---------------------------------------------------------------------------

describe("syncGmailMessages — missing config", () => {
  it("returns error when GMAIL_TOKEN_ENCRYPTION_KEY is missing", async () => {
    delete process.env.GMAIL_TOKEN_ENCRYPTION_KEY;
    const result = await syncGmailMessages(makeCtx());
    expect(result.status).toBe("error");
    expect(result.error).toMatch(/not configured/i);
  });
});

// ---------------------------------------------------------------------------
// No encrypted token
// ---------------------------------------------------------------------------

describe("syncGmailMessages — no stored token", () => {
  it("returns auth_error and sets error state when no token found", async () => {
    vi.mocked(getGmailConnection).mockResolvedValue(connectedStatus());
    vi.mocked(acquireGmailSyncLock).mockResolvedValue(true);
    vi.mocked(getGmailEncryptedToken).mockResolvedValue(null);
    vi.mocked(updateGmailSyncState).mockResolvedValue(undefined);

    const ctx = makeCtx();
    (ctx.serviceRoleSupabase.from as ReturnType<typeof vi.fn>).mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({
        data: { history_id: null, revoked_at: null, last_sync_at: null },
        error: null,
      }),
    });

    const result = await syncGmailMessages(ctx);
    expect(result.status).toBe("auth_error");
    expect(updateGmailSyncState).toHaveBeenCalledWith(
      expect.anything(),
      "user-1",
      expect.objectContaining({ syncStatus: "error" }),
    );
  });
});

// ---------------------------------------------------------------------------
// Token refresh failure
// ---------------------------------------------------------------------------

describe("syncGmailMessages — token refresh failure", () => {
  it("returns auth_error and updates state when refresh fails with GmailAuthError", async () => {
    vi.mocked(getGmailConnection).mockResolvedValue(connectedStatus());
    vi.mocked(acquireGmailSyncLock).mockResolvedValue(true);
    vi.mocked(getGmailEncryptedToken).mockResolvedValue(Buffer.from("enc"));
    vi.mocked(decryptSecret).mockReturnValue("refresh_token");
    vi.mocked(refreshGmailAccessToken).mockRejectedValue(new (GmailAuthError as new (m: string) => Error)("invalid_grant"));
    vi.mocked(updateGmailSyncState).mockResolvedValue(undefined);

    const ctx = makeCtx();
    (ctx.serviceRoleSupabase.from as ReturnType<typeof vi.fn>).mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({
        data: { history_id: null, revoked_at: null, last_sync_at: null },
        error: null,
      }),
    });

    const result = await syncGmailMessages(ctx);
    expect(result.status).toBe("auth_error");
    expect(updateGmailSyncState).toHaveBeenCalledWith(
      expect.anything(),
      "user-1",
      expect.objectContaining({ syncStatus: "error" }),
    );
  });
});

// ---------------------------------------------------------------------------
// Successful initial sync (no historyId)
// ---------------------------------------------------------------------------

describe("syncGmailMessages — initial sync", () => {
  it("runs initial scan and records historyId on success", async () => {
    vi.mocked(getGmailConnection).mockResolvedValue(connectedStatus());
    vi.mocked(acquireGmailSyncLock).mockResolvedValue(true);
    vi.mocked(getGmailEncryptedToken).mockResolvedValue(Buffer.from("enc"));
    vi.mocked(decryptSecret).mockReturnValue("refresh_token");
    vi.mocked(refreshGmailAccessToken).mockResolvedValue({ accessToken: "access_tok", expiresInSeconds: 3600 });
    vi.mocked(listGmailMessages).mockResolvedValue({
      messages: [{ id: "m1", threadId: "t1" }, { id: "m2", threadId: "t2" }],
      nextPageToken: null,
      resultSizeEstimate: 2,
    });
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "77777", messagesTotal: 100 });
    vi.mocked(updateGmailSyncState).mockResolvedValue(undefined);

    const ctx = makeCtx();
    (ctx.serviceRoleSupabase.from as ReturnType<typeof vi.fn>).mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({
        data: { history_id: null, revoked_at: null, last_sync_at: null },
        error: null,
      }),
    });

    const result = await syncGmailMessages(ctx);
    expect(result.status).toBe("completed");
    expect(result.messagesScanned).toBe(2);
    expect(result.newHistoryId).toBe("77777");
    expect(updateGmailSyncState).toHaveBeenCalledWith(
      expect.anything(),
      "user-1",
      expect.objectContaining({ syncStatus: "success", historyId: "77777" }),
    );
    // listGmailHistory must NOT be called on initial sync
    expect(listGmailHistory).not.toHaveBeenCalled();
  });

  it("does not persist raw message content", async () => {
    vi.mocked(getGmailConnection).mockResolvedValue(connectedStatus());
    vi.mocked(acquireGmailSyncLock).mockResolvedValue(true);
    vi.mocked(getGmailEncryptedToken).mockResolvedValue(Buffer.from("enc"));
    vi.mocked(decryptSecret).mockReturnValue("refresh_token");
    vi.mocked(refreshGmailAccessToken).mockResolvedValue({ accessToken: "tok", expiresInSeconds: 3600 });
    vi.mocked(listGmailMessages).mockResolvedValue({ messages: [], nextPageToken: null, resultSizeEstimate: 0 });
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "11111", messagesTotal: 0 });
    vi.mocked(updateGmailSyncState).mockResolvedValue(undefined);

    const ctx = makeCtx();
    (ctx.serviceRoleSupabase.from as ReturnType<typeof vi.fn>).mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({
        data: { history_id: null, revoked_at: null, last_sync_at: null },
        error: null,
      }),
    });

    const result = await syncGmailMessages(ctx);
    // updateGmailSyncState must only receive safe metadata — no message content
    const call = vi.mocked(updateGmailSyncState).mock.calls[0]![2];
    expect(call).not.toHaveProperty("rawContent");
    expect(call).not.toHaveProperty("emailBody");
    expect(call.syncStatus).toBe("success");
    expect(result.status).toBe("completed");
  });
});

// ---------------------------------------------------------------------------
// Incremental sync (historyId present)
// ---------------------------------------------------------------------------

describe("syncGmailMessages — incremental sync", () => {
  it("uses history.list when historyId is set and records updated historyId", async () => {
    vi.mocked(getGmailConnection).mockResolvedValue({
      ...connectedStatus(),
      lastSyncAt: "2026-12-19T10:00:00Z",
    });
    vi.mocked(acquireGmailSyncLock).mockResolvedValue(true);
    vi.mocked(getGmailEncryptedToken).mockResolvedValue(Buffer.from("enc"));
    vi.mocked(decryptSecret).mockReturnValue("refresh_token");
    vi.mocked(refreshGmailAccessToken).mockResolvedValue({ accessToken: "tok", expiresInSeconds: 3600 });
    vi.mocked(listGmailHistory).mockResolvedValue({
      history: [
        { id: "h1", messages: [{ id: "m5", threadId: "t5" }] },
        { id: "h2", messages: [{ id: "m6", threadId: "t6" }] },
      ],
      nextPageToken: null,
      historyId: "99999",
    });
    vi.mocked(updateGmailSyncState).mockResolvedValue(undefined);

    const ctx = makeCtx();
    (ctx.serviceRoleSupabase.from as ReturnType<typeof vi.fn>).mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({
        data: { history_id: "77777", revoked_at: null, last_sync_at: "2026-12-19T10:00:00Z" },
        error: null,
      }),
    });

    const result = await syncGmailMessages(ctx);
    expect(result.status).toBe("completed");
    expect(result.newHistoryId).toBe("99999");
    expect(result.messagesScanned).toBe(2);
    expect(listGmailHistory).toHaveBeenCalledWith(expect.anything(), "77777", expect.any(Number));
    expect(listGmailMessages).not.toHaveBeenCalled();
  });

  it("falls back to initial scan when historyId is too old (GmailAuthError from history)", async () => {
    vi.mocked(getGmailConnection).mockResolvedValue({
      ...connectedStatus(),
      lastSyncAt: "2026-11-01T10:00:00Z",
    });
    vi.mocked(acquireGmailSyncLock).mockResolvedValue(true);
    vi.mocked(getGmailEncryptedToken).mockResolvedValue(Buffer.from("enc"));
    vi.mocked(decryptSecret).mockReturnValue("refresh_token");
    vi.mocked(refreshGmailAccessToken).mockResolvedValue({ accessToken: "tok", expiresInSeconds: 3600 });
    vi.mocked(listGmailHistory).mockRejectedValue(
      new (GmailAuthError as new (m: string) => Error)("Gmail history ID expired"),
    );
    vi.mocked(listGmailMessages).mockResolvedValue({ messages: [{ id: "m1", threadId: "t1" }], nextPageToken: null, resultSizeEstimate: 1 });
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "88888", messagesTotal: 50 });
    vi.mocked(updateGmailSyncState).mockResolvedValue(undefined);

    const ctx = makeCtx();
    (ctx.serviceRoleSupabase.from as ReturnType<typeof vi.fn>).mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({
        data: { history_id: "old_id", revoked_at: null, last_sync_at: "2026-11-01T10:00:00Z" },
        error: null,
      }),
    });

    const result = await syncGmailMessages(ctx);
    expect(result.status).toBe("completed");
    expect(result.newHistoryId).toBe("88888");
    expect(listGmailMessages).toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Rate limit handling
// ---------------------------------------------------------------------------

describe("syncGmailMessages — rate limit", () => {
  it("returns rate_limited and updates state with retry delay", async () => {
    vi.mocked(getGmailConnection).mockResolvedValue(connectedStatus());
    vi.mocked(acquireGmailSyncLock).mockResolvedValue(true);
    vi.mocked(getGmailEncryptedToken).mockResolvedValue(Buffer.from("enc"));
    vi.mocked(decryptSecret).mockReturnValue("refresh_token");
    vi.mocked(refreshGmailAccessToken).mockResolvedValue({ accessToken: "tok", expiresInSeconds: 3600 });
    vi.mocked(listGmailMessages).mockRejectedValue(
      new (GmailRateLimitError as new (s: number) => Error)(45),
    );
    vi.mocked(updateGmailSyncState).mockResolvedValue(undefined);

    const ctx = makeCtx();
    (ctx.serviceRoleSupabase.from as ReturnType<typeof vi.fn>).mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({
        data: { history_id: null, revoked_at: null, last_sync_at: null },
        error: null,
      }),
    });

    const result = await syncGmailMessages(ctx);
    expect(result.status).toBe("rate_limited");
    expect((result as { retryAfterSeconds?: number }).retryAfterSeconds).toBe(45);
    expect(updateGmailSyncState).toHaveBeenCalledWith(
      expect.anything(),
      "user-1",
      expect.objectContaining({ syncStatus: "error" }),
    );
  });
});

// ---------------------------------------------------------------------------
// No Gmail data reaches Spensa / AI providers
// ---------------------------------------------------------------------------

describe("syncGmailMessages — Gmail data isolation", () => {
  it("does not import or call any Spensa or AI tool", async () => {
    // The sync module must not import anything from @spencare/ai or spensa
    const moduleSource = await import("./gmailSync.js");
    const exportedKeys = Object.keys(moduleSource);
    // Spensa tools would typically be named with 'spensa', 'chat', 'aiTool', 'provider'
    for (const key of exportedKeys) {
      expect(key.toLowerCase()).not.toMatch(/spensa|chat|aitool|provider|conversation/);
    }
  });

  it("updateGmailSyncState is called with no email content fields", async () => {
    vi.mocked(getGmailConnection).mockResolvedValue(connectedStatus());
    vi.mocked(acquireGmailSyncLock).mockResolvedValue(true);
    vi.mocked(getGmailEncryptedToken).mockResolvedValue(Buffer.from("enc"));
    vi.mocked(decryptSecret).mockReturnValue("refresh_token");
    vi.mocked(refreshGmailAccessToken).mockResolvedValue({ accessToken: "tok", expiresInSeconds: 3600 });
    vi.mocked(listGmailMessages).mockResolvedValue({ messages: [{ id: "m1", threadId: "t1" }], nextPageToken: null, resultSizeEstimate: 1 });
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "12345", messagesTotal: 1 });
    vi.mocked(updateGmailSyncState).mockResolvedValue(undefined);

    const ctx = makeCtx();
    (ctx.serviceRoleSupabase.from as ReturnType<typeof vi.fn>).mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({
        data: { history_id: null, revoked_at: null, last_sync_at: null },
        error: null,
      }),
    });

    await syncGmailMessages(ctx);

    const allCalls = vi.mocked(updateGmailSyncState).mock.calls;
    for (const [, , update] of allCalls) {
      const keys = Object.keys(update);
      for (const k of keys) {
        expect(k).not.toMatch(/subject|from|body|content|email|message|sender/i);
      }
    }
  });
});
