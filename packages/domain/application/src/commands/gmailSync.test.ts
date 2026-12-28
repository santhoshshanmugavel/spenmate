import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { TypedSupabaseClient } from "@spencare/domain-infra";

// Mock domain-infra before importing the module under test
vi.mock("@spencare/domain-infra", () => ({
  decryptSecret: vi.fn(() => "refresh_token"),
  getGmailEncryptedToken: vi.fn(),
  acquireGmailSyncLock: vi.fn(),
  releaseGmailSyncLock: vi.fn(),
  getGmailConnection: vi.fn(),
  refreshGmailAccessToken: vi.fn(),
  listGmailMessages: vi.fn(),
  getGmailProfile: vi.fn(),
  listGmailHistory: vi.fn(),
  getGmailMessageMetadata: vi.fn(),
  getGmailMessageText: vi.fn(),
  listGmailSyncMessageAttempts: vi.fn(),
  beginGmailSyncMessageAttempt: vi.fn(),
  resolveGmailSyncMessageAttempt: vi.fn(),
  recordGmailSyncMessageAttemptFailure: vi.fn(),
  quarantineStalledGmailSyncMessageAttempt: vi.fn(),
  revertGmailSyncMessageAttemptBegin: vi.fn(),
  recordGmailSyncMessageRateLimitAbort: vi.fn(),
  requeueGmailSyncMessageAttempt: vi.fn(),
  listQuarantinedGmailSyncMessageAttempts: vi.fn(),
  GmailAuthError: class GmailAuthError extends Error {
    constructor(msg: string) { super(msg); this.name = "GmailAuthError"; }
  },
  GmailHistoryExpiredError: class GmailHistoryExpiredError extends Error {
    constructor(msg = "expired") { super(msg); this.name = "GmailHistoryExpiredError"; }
  },
  GmailRateLimitError: class GmailRateLimitError extends Error {
    retryAfterSeconds: number;
    constructor(s: number) { super("Rate limited"); this.name = "GmailRateLimitError"; this.retryAfterSeconds = s; }
  },
}));

// Mock processGmailMessageForCandidates to avoid real DB in unit tests
vi.mock("./gmailCandidates.js", () => ({
  processGmailMessageForCandidates: vi.fn().mockResolvedValue({ status: "skipped", reason: "non_financial" }),
}));

import {
  decryptSecret,
  getGmailEncryptedToken,
  acquireGmailSyncLock,
  releaseGmailSyncLock,
  getGmailConnection,
  refreshGmailAccessToken,
  listGmailMessages,
  getGmailProfile,
  listGmailHistory,
  getGmailMessageMetadata,
  getGmailMessageText,
  listGmailSyncMessageAttempts,
  beginGmailSyncMessageAttempt,
  resolveGmailSyncMessageAttempt,
  recordGmailSyncMessageAttemptFailure,
  quarantineStalledGmailSyncMessageAttempt,
  revertGmailSyncMessageAttemptBegin,
  recordGmailSyncMessageRateLimitAbort,
  requeueGmailSyncMessageAttempt,
  listQuarantinedGmailSyncMessageAttempts,
  GmailAuthError,
  GmailHistoryExpiredError,
  GmailRateLimitError,
} from "@spencare/domain-infra";
import { processGmailMessageForCandidates } from "./gmailCandidates.js";

import {
  syncGmailMessages,
  requeueQuarantinedGmailMessage,
  listQuarantinedGmailMessages,
  GMAIL_SYNC_MESSAGE_MAX_ATTEMPTS,
  GMAIL_SYNC_MESSAGE_MAX_RATE_LIMIT_ABORTS,
} from "./gmailSync.js";
import type { AuthContext } from "../types.js";

const TEST_KEY = "a".repeat(64);

interface SyncRow {
  history_id: string | null;
  revoked_at: string | null;
  last_sync_at: string | null;
}

function makeCtx(row: SyncRow | null = { history_id: null, revoked_at: null, last_sync_at: null }): AuthContext {
  const chain = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data: row, error: null }),
  };
  return {
    userId: "user-1",
    email: "user@example.com",
    supabase: {} as TypedSupabaseClient,
    serviceRoleSupabase: { from: vi.fn().mockReturnValue(chain) } as unknown as TypedSupabaseClient,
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

/** Standard happy-path stubs: active connection, lock acquired, token present, refresh works. */
function primeHappyPath() {
  vi.mocked(getGmailConnection).mockResolvedValue(connectedStatus());
  vi.mocked(acquireGmailSyncLock).mockResolvedValue(true);
  vi.mocked(getGmailEncryptedToken).mockResolvedValue(Buffer.from("enc"));
  vi.mocked(decryptSecret).mockReturnValue("refresh_token");
  vi.mocked(refreshGmailAccessToken).mockResolvedValue({ accessToken: "tok", expiresInSeconds: 3600 });
  vi.mocked(releaseGmailSyncLock).mockResolvedValue(true);
  // Extraction pass: default to no messages so existing tests are unaffected.
  vi.mocked(getGmailMessageMetadata).mockResolvedValue({
    id: "m1",
    threadId: "t1",
    historyId: "H1",
    internalDate: "1700000000000",
    headers: { From: "alerts@hdfcbank.com", Subject: "Alert", Date: "Mon, 1 Jan 2026 10:00:00 +0000" },
  });
  vi.mocked(getGmailMessageText).mockResolvedValue({ text: "Your account has been debited INR 500.", truncated: false });
  vi.mocked(processGmailMessageForCandidates).mockResolvedValue({ status: "skipped", reason: "non_financial" });
  // Message-attempt ledger: no prior attempts, every write succeeds — tests
  // that don't care about retry/quarantine mechanics see today's behavior.
  vi.mocked(listGmailSyncMessageAttempts).mockResolvedValue([]);
  vi.mocked(beginGmailSyncMessageAttempt).mockResolvedValue(undefined);
  vi.mocked(resolveGmailSyncMessageAttempt).mockResolvedValue(undefined);
  vi.mocked(recordGmailSyncMessageAttemptFailure).mockResolvedValue(undefined);
  vi.mocked(quarantineStalledGmailSyncMessageAttempt).mockResolvedValue(undefined);
  vi.mocked(revertGmailSyncMessageAttemptBegin).mockResolvedValue(undefined);
  vi.mocked(recordGmailSyncMessageRateLimitAbort).mockResolvedValue(undefined);
}

/**
 * In-memory fake backing `gmail_sync_message_attempts` row-by-message-id,
 * wired into the mocked repo functions so state persists ACROSS multiple
 * sequential calls to syncGmailMessages within one test — simulating
 * separate sync runs the way the real durable table would.
 */
function makeAttemptsStore() {
  interface Row {
    gmail_message_id: string;
    gmail_thread_id: string | null;
    sender_domain: string | null;
    attempts: number;
    consecutive_rate_limit_aborts: number;
    status: "in_progress" | "failed" | "quarantined";
    last_error_category: string | null;
    last_error_detail: string | null;
    quarantined_at: string | null;
  }
  const store = new Map<string, Row>();

  vi.mocked(listGmailSyncMessageAttempts).mockImplementation(async (_client, _userId, ids: string[]) =>
    ids.map((id) => store.get(id)).filter((r): r is Row => r !== undefined) as never,
  );
  vi.mocked(beginGmailSyncMessageAttempt).mockImplementation(async (_client, _userId, messageId: string, attempts: number) => {
    const existing = store.get(messageId);
    store.set(messageId, {
      gmail_message_id: messageId,
      gmail_thread_id: existing?.gmail_thread_id ?? null,
      sender_domain: existing?.sender_domain ?? null,
      attempts,
      consecutive_rate_limit_aborts: existing?.consecutive_rate_limit_aborts ?? 0,
      status: "in_progress",
      last_error_category: existing?.last_error_category ?? null,
      last_error_detail: existing?.last_error_detail ?? null,
      quarantined_at: existing?.quarantined_at ?? null,
    });
  });
  vi.mocked(resolveGmailSyncMessageAttempt).mockImplementation(async (_client, _userId, messageId: string) => {
    store.delete(messageId);
  });
  vi.mocked(recordGmailSyncMessageAttemptFailure).mockImplementation(
    async (_client, _userId, messageId: string, input: { attempts: number; status: "failed" | "quarantined"; category: string; detail: string; gmailThreadId: string | null; senderDomain: string | null }) => {
      store.set(messageId, {
        gmail_message_id: messageId,
        gmail_thread_id: input.gmailThreadId,
        sender_domain: input.senderDomain,
        attempts: input.attempts,
        consecutive_rate_limit_aborts: 0,
        status: input.status,
        last_error_category: input.category,
        last_error_detail: input.detail,
        quarantined_at: input.status === "quarantined" ? "2026-01-01T00:00:00Z" : null,
      });
    },
  );
  vi.mocked(quarantineStalledGmailSyncMessageAttempt).mockImplementation(async (_client, _userId, messageId: string, category: string) => {
    const existing = store.get(messageId);
    if (!existing) return;
    store.set(messageId, { ...existing, status: "quarantined", last_error_category: category, quarantined_at: "2026-01-01T00:00:00Z" });
  });
  vi.mocked(revertGmailSyncMessageAttemptBegin).mockImplementation(async (_client, _userId, messageId: string, priorRow: Row | null) => {
    if (!priorRow) store.delete(messageId);
    else store.set(messageId, priorRow);
  });
  vi.mocked(recordGmailSyncMessageRateLimitAbort).mockImplementation(
    async (
      _client,
      _userId,
      messageId: string,
      input: {
        priorRow: Row | null;
        consecutiveRateLimitAborts: number;
        quarantine: boolean;
        gmailThreadId: string | null;
        senderDomain: string | null;
      },
    ) => {
      store.set(messageId, {
        gmail_message_id: messageId,
        gmail_thread_id: input.gmailThreadId,
        sender_domain: input.senderDomain,
        attempts: input.priorRow?.attempts ?? 0,
        consecutive_rate_limit_aborts: input.consecutiveRateLimitAborts,
        status: input.quarantine ? "quarantined" : "failed",
        last_error_category: "rate_limited",
        last_error_detail: input.priorRow?.last_error_detail ?? null,
        quarantined_at: input.quarantine ? "2026-01-01T00:00:00Z" : null,
      });
    },
  );

  return store;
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
// Connection gating
// ---------------------------------------------------------------------------

describe("syncGmailMessages — connection gating", () => {
  it("returns skipped_no_connection when no connection exists", async () => {
    vi.mocked(getGmailConnection).mockResolvedValue(null);
    const result = await syncGmailMessages(makeCtx());
    expect(result.status).toBe("skipped_no_connection");
    expect(acquireGmailSyncLock).not.toHaveBeenCalled();
  });

  it("returns skipped_no_connection when connection is inactive", async () => {
    vi.mocked(getGmailConnection).mockResolvedValue({
      ...connectedStatus(),
      isActive: false,
      revokedAt: "2026-12-19T00:00:00Z",
    });
    const result = await syncGmailMessages(makeCtx());
    expect(result.status).toBe("skipped_no_connection");
    expect(acquireGmailSyncLock).not.toHaveBeenCalled();
  });

  it("returns error when GMAIL_TOKEN_ENCRYPTION_KEY is missing", async () => {
    delete process.env.GMAIL_TOKEN_ENCRYPTION_KEY;
    const result = await syncGmailMessages(makeCtx());
    expect(result.status).toBe("error");
    expect(result.error).toMatch(/not configured/i);
  });
});

// ---------------------------------------------------------------------------
// Lease acquisition / ownership
// ---------------------------------------------------------------------------

describe("syncGmailMessages — sync lease", () => {
  it("returns skipped_concurrent and writes nothing when the lease is held", async () => {
    vi.mocked(getGmailConnection).mockResolvedValue(connectedStatus());
    vi.mocked(acquireGmailSyncLock).mockResolvedValue(false);
    const result = await syncGmailMessages(makeCtx());
    expect(result.status).toBe("skipped_concurrent");
    expect(releaseGmailSyncLock).not.toHaveBeenCalled();
  });

  it("acquires and releases with the same per-execution owner token", async () => {
    primeHappyPath();
    vi.mocked(listGmailMessages).mockResolvedValue({ messages: [], nextPageToken: null, resultSizeEstimate: 0 });
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "100", messagesTotal: 0 });

    await syncGmailMessages(makeCtx());

    const acquireOwner = vi.mocked(acquireGmailSyncLock).mock.calls[0]![2];
    const releaseOwner = vi.mocked(releaseGmailSyncLock).mock.calls[0]![2];
    expect(acquireOwner).toBeTruthy();
    expect(releaseOwner).toBe(acquireOwner);
  });

  it("returns lock_lost when release finds the lease owned by a newer execution", async () => {
    primeHappyPath();
    vi.mocked(releaseGmailSyncLock).mockResolvedValue(false);
    vi.mocked(listGmailMessages).mockResolvedValue({ messages: [], nextPageToken: null, resultSizeEstimate: 0 });
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "100", messagesTotal: 0 });

    const result = await syncGmailMessages(makeCtx());
    expect(result.status).toBe("lock_lost");
  });

  it("recovers a stale lease: acquisition proceeds when the repo's conditional update matches (expired lease)", async () => {
    // The expiry condition lives in the SQL update; from the application's
    // perspective a crashed holder simply means acquireGmailSyncLock returns
    // true for the next execution.
    primeHappyPath();
    vi.mocked(listGmailMessages).mockResolvedValue({ messages: [], nextPageToken: null, resultSizeEstimate: 0 });
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "100", messagesTotal: 0 });

    const result = await syncGmailMessages(makeCtx());
    expect(result.status).toBe("completed");
    expect(acquireGmailSyncLock).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Token / credential failures
// ---------------------------------------------------------------------------

describe("syncGmailMessages — credential failures", () => {
  it("returns auth_error when no encrypted token is stored", async () => {
    vi.mocked(getGmailConnection).mockResolvedValue(connectedStatus());
    vi.mocked(acquireGmailSyncLock).mockResolvedValue(true);
    vi.mocked(getGmailEncryptedToken).mockResolvedValue(null);
    vi.mocked(releaseGmailSyncLock).mockResolvedValue(true);

    const result = await syncGmailMessages(makeCtx());
    expect(result.status).toBe("auth_error");
    expect(releaseGmailSyncLock).toHaveBeenCalledWith(
      expect.anything(), "user-1", expect.any(String),
      expect.objectContaining({ syncStatus: "error" }),
    );
  });

  it("returns auth_error when token refresh fails with GmailAuthError", async () => {
    primeHappyPath();
    vi.mocked(refreshGmailAccessToken).mockRejectedValue(
      new (GmailAuthError as new (m: string) => Error)("invalid_grant"),
    );

    const result = await syncGmailMessages(makeCtx());
    expect(result.status).toBe("auth_error");
    expect(releaseGmailSyncLock).toHaveBeenCalledWith(
      expect.anything(), "user-1", expect.any(String),
      expect.objectContaining({ syncStatus: "error" }),
    );
  });
});

// ---------------------------------------------------------------------------
// Initial sync: cursor ordering and gap safety
// ---------------------------------------------------------------------------

describe("syncGmailMessages — initial sync gap safety", () => {
  it("captures the profile historyId BEFORE listing messages", async () => {
    primeHappyPath();
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "H0", messagesTotal: 10 });
    vi.mocked(listGmailMessages).mockResolvedValue({
      messages: [{ id: "m1", threadId: "t1" }],
      nextPageToken: null,
      resultSizeEstimate: 1,
    });

    await syncGmailMessages(makeCtx());

    const profileOrder = vi.mocked(getGmailProfile).mock.invocationCallOrder[0]!;
    const listOrder = vi.mocked(listGmailMessages).mock.invocationCallOrder[0]!;
    expect(profileOrder).toBeLessThan(listOrder);
  });

  it("persists the pre-listing cursor even when a newer historyId exists later (message arriving mid-scan)", async () => {
    primeHappyPath();
    // H0 before listing; if the code re-read the profile after the listing it
    // would get H1 and a message arriving in between would fall in the gap.
    vi.mocked(getGmailProfile)
      .mockResolvedValueOnce({ historyId: "H0", messagesTotal: 10 })
      .mockResolvedValue({ historyId: "H1", messagesTotal: 11 });
    vi.mocked(listGmailMessages).mockResolvedValue({
      messages: [{ id: "m1", threadId: "t1" }],
      nextPageToken: null,
      resultSizeEstimate: 1,
    });

    const result = await syncGmailMessages(makeCtx());

    expect(getGmailProfile).toHaveBeenCalledTimes(1);
    expect(result.newHistoryId).toBe("H0");
    expect(releaseGmailSyncLock).toHaveBeenCalledWith(
      expect.anything(), "user-1", expect.any(String),
      expect.objectContaining({ historyId: "H0", syncStatus: "success" }),
    );
  });

  it("paginates the initial listing until exhausted", async () => {
    primeHappyPath();
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "H0", messagesTotal: 3 });
    vi.mocked(listGmailMessages)
      .mockResolvedValueOnce({
        messages: [{ id: "m1", threadId: "t1" }],
        nextPageToken: "p2",
        resultSizeEstimate: 3,
      })
      .mockResolvedValueOnce({
        messages: [{ id: "m2", threadId: "t2" }, { id: "m3", threadId: "t3" }],
        nextPageToken: null,
        resultSizeEstimate: 3,
      });

    const result = await syncGmailMessages(makeCtx());

    expect(listGmailMessages).toHaveBeenCalledTimes(2);
    expect(listGmailMessages).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ pageToken: "p2" }),
    );
    expect(result.status).toBe("completed");
    expect(result.messagesScanned).toBe(3);
  });

  it("does not advance the cursor when the initial listing hits the page bound", async () => {
    primeHappyPath();
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "H0", messagesTotal: 999999 });
    // Every page has a next token -> bound reached before exhaustion.
    vi.mocked(listGmailMessages).mockResolvedValue({
      messages: [{ id: "m1", threadId: "t1" }],
      nextPageToken: "more",
      resultSizeEstimate: 999999,
    });

    const result = await syncGmailMessages(makeCtx());

    expect(result.status).toBe("partial");
    expect(releaseGmailSyncLock).toHaveBeenCalledWith(
      expect.anything(), "user-1", expect.any(String),
      expect.objectContaining({ historyId: null, syncStatus: "idle" }),
    );
  });

  it("does not advance the cursor when the profile provides no historyId", async () => {
    primeHappyPath();
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "", messagesTotal: 0 });
    vi.mocked(listGmailMessages).mockResolvedValue({ messages: [], nextPageToken: null, resultSizeEstimate: 0 });

    const result = await syncGmailMessages(makeCtx());
    expect(result.status).toBe("partial");
    expect(result.newHistoryId).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Incremental sync: pagination and cursor correctness
// ---------------------------------------------------------------------------

describe("syncGmailMessages — incremental sync", () => {
  const rowWithCursor: SyncRow = {
    history_id: "77777",
    revoked_at: null,
    last_sync_at: "2026-12-19T10:00:00Z",
  };

  it("follows history pages and persists the final historyId when complete", async () => {
    primeHappyPath();
    vi.mocked(listGmailHistory)
      .mockResolvedValueOnce({
        history: [{ id: "80000", messages: [{ id: "m5", threadId: "t5" }] }],
        nextPageToken: "page2",
        historyId: "80100",
      })
      .mockResolvedValueOnce({
        history: [{ id: "80100", messages: [{ id: "m6", threadId: "t6" }] }],
        nextPageToken: null,
        historyId: "80200",
      });

    const result = await syncGmailMessages(makeCtx(rowWithCursor));

    expect(listGmailHistory).toHaveBeenCalledTimes(2);
    expect(listGmailMessages).not.toHaveBeenCalled();
    expect(result.status).toBe("completed");
    expect(result.newHistoryId).toBe("80200");
    expect(releaseGmailSyncLock).toHaveBeenCalledWith(
      expect.anything(), "user-1", expect.any(String),
      expect.objectContaining({ historyId: "80200", syncStatus: "success" }),
    );
  });

  it("persists only the last processed record id when history pagination is bounded", async () => {
    primeHappyPath();
    let n = 0;
    vi.mocked(listGmailHistory).mockImplementation(async () => {
      n += 1;
      return {
        history: [{ id: String(90000 + n), messages: [] }],
        nextPageToken: "more",
        historyId: "999999", // response-level cursor is AHEAD of processed records
      };
    });

    const result = await syncGmailMessages(makeCtx(rowWithCursor));

    expect(result.status).toBe("partial");
    // 10 pages max -> last processed record id is 90010, never 999999.
    expect(result.newHistoryId).toBe("90010");
    expect(releaseGmailSyncLock).toHaveBeenCalledWith(
      expect.anything(), "user-1", expect.any(String),
      expect.objectContaining({ historyId: "90010" }),
    );
  });

  it("recovers from an expired cursor with a bounded rescan and does NOT report auth failure", async () => {
    primeHappyPath();
    vi.mocked(listGmailHistory).mockRejectedValue(
      new (GmailHistoryExpiredError as new (m?: string) => Error)(),
    );
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "H0", messagesTotal: 5 });
    vi.mocked(listGmailMessages).mockResolvedValue({
      messages: [{ id: "m1", threadId: "t1" }],
      nextPageToken: null,
      resultSizeEstimate: 1,
    });

    const result = await syncGmailMessages(makeCtx(rowWithCursor));

    expect(result.status).toBe("completed");
    expect(result.newHistoryId).toBe("H0");
    expect(releaseGmailSyncLock).toHaveBeenCalledWith(
      expect.anything(), "user-1", expect.any(String),
      expect.objectContaining({ syncStatus: "success", lastSyncError: null }),
    );
    // Connection is not treated as revoked: no error state written.
    const releaseState = vi.mocked(releaseGmailSyncLock).mock.calls[0]![3];
    expect(releaseState.syncStatus).not.toBe("error");
  });

  it("returns auth_error only for a real 401-class failure", async () => {
    primeHappyPath();
    vi.mocked(listGmailHistory).mockRejectedValue(
      new (GmailAuthError as new (m: string) => Error)("unauthorized"),
    );

    const result = await syncGmailMessages(makeCtx(rowWithCursor));
    expect(result.status).toBe("auth_error");
    expect(releaseGmailSyncLock).toHaveBeenCalledWith(
      expect.anything(), "user-1", expect.any(String),
      expect.objectContaining({ syncStatus: "error", lastSyncError: "Gmail credentials revoked or expired." }),
    );
  });
});

// ---------------------------------------------------------------------------
// Rate limiting
// ---------------------------------------------------------------------------

describe("syncGmailMessages — rate limit", () => {
  it("returns rate_limited with retry delay and records error state", async () => {
    primeHappyPath();
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "H0", messagesTotal: 0 });
    vi.mocked(listGmailMessages).mockRejectedValue(
      new (GmailRateLimitError as new (s: number) => Error)(45),
    );

    const result = await syncGmailMessages(makeCtx());
    expect(result.status).toBe("rate_limited");
    expect(result.retryAfterSeconds).toBe(45);
    expect(releaseGmailSyncLock).toHaveBeenCalledWith(
      expect.anything(), "user-1", expect.any(String),
      expect.objectContaining({ syncStatus: "error" }),
    );
  });
});

// ---------------------------------------------------------------------------
// Gmail data isolation
// ---------------------------------------------------------------------------

describe("syncGmailMessages — Gmail data isolation", () => {
  it("does not export anything named for Spensa or AI tools", async () => {
    const moduleSource = await import("./gmailSync.js");
    for (const key of Object.keys(moduleSource)) {
      expect(key.toLowerCase()).not.toMatch(/spensa|chat|aitool|provider|conversation/);
    }
  });

  it("never writes email content fields to sync state", async () => {
    primeHappyPath();
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "H0", messagesTotal: 1 });
    vi.mocked(listGmailMessages).mockResolvedValue({
      messages: [{ id: "m1", threadId: "t1" }],
      nextPageToken: null,
      resultSizeEstimate: 1,
    });

    await syncGmailMessages(makeCtx());

    for (const call of vi.mocked(releaseGmailSyncLock).mock.calls) {
      for (const key of Object.keys(call[3])) {
        // message(?!s): allows safe plural count fields like
        // messagesQuarantinedLastSync/messagesScanned while still catching
        // any singular email-content-smelling field (e.g. "messageBody").
        expect(key).not.toMatch(/subject|from|body|content|email|message(?!s)|sender/i);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Extraction pass (Phase 1D)
// ---------------------------------------------------------------------------

describe("syncGmailMessages — extraction pass", () => {
  it("fetches metadata before body for each message", async () => {
    primeHappyPath();
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "H0", messagesTotal: 1 });
    vi.mocked(listGmailMessages).mockResolvedValue({
      messages: [{ id: "m1", threadId: "t1" }],
      nextPageToken: null,
      resultSizeEstimate: 1,
    });

    await syncGmailMessages(makeCtx());

    // metadata must be called before body
    expect(getGmailMessageMetadata).toHaveBeenCalledWith("tok", "m1", ["From", "Subject", "Date"]);
    expect(getGmailMessageText).toHaveBeenCalledWith("tok", "m1");
    const metaOrder = vi.mocked(getGmailMessageMetadata).mock.invocationCallOrder[0]!;
    const bodyOrder = vi.mocked(getGmailMessageText).mock.invocationCallOrder[0]!;
    expect(metaOrder).toBeLessThan(bodyOrder);
  });

  it("skips body fetch for clearly non-financial senders (gmail.com)", async () => {
    primeHappyPath();
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "H0", messagesTotal: 1 });
    vi.mocked(listGmailMessages).mockResolvedValue({
      messages: [{ id: "m2", threadId: "t2" }],
      nextPageToken: null,
      resultSizeEstimate: 1,
    });
    vi.mocked(getGmailMessageMetadata).mockResolvedValue({
      id: "m2",
      threadId: "t2",
      historyId: "H1",
      internalDate: "1700000000000",
      headers: { From: "friend@gmail.com", Subject: "Hey there", Date: "Mon, 1 Jan 2026 10:00:00 +0000" },
    });

    await syncGmailMessages(makeCtx());

    expect(getGmailMessageText).not.toHaveBeenCalled();
    expect(processGmailMessageForCandidates).not.toHaveBeenCalled();
  });

  it("handles display-name From: header format ('Name <email>') without false negative", async () => {
    // Regression for the '>' trailing character bug: "HDFC Bank <alerts@hdfcbank.com>"
    // must NOT be skipped by the financial-sender pre-filter.
    primeHappyPath();
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "H0", messagesTotal: 1 });
    vi.mocked(listGmailMessages).mockResolvedValue({
      messages: [{ id: "m-displayname", threadId: "t-dn" }],
      nextPageToken: null,
      resultSizeEstimate: 1,
    });
    vi.mocked(getGmailMessageMetadata).mockResolvedValue({
      id: "m-displayname",
      threadId: "t-dn",
      historyId: "H1",
      internalDate: "1700000000000",
      // Real Gmail API returns display-name format for From: header.
      headers: { From: "HDFC Bank Alerts <alerts@hdfcbank.com>", Subject: "Debit Alert", Date: "Mon, 1 Jan 2026 10:00:00 +0000" },
    });
    vi.mocked(getGmailMessageText).mockResolvedValue({ text: "Your account was debited INR 500.", truncated: false });

    await syncGmailMessages(makeCtx());

    // Must reach processGmailMessageForCandidates despite display-name format.
    expect(processGmailMessageForCandidates).toHaveBeenCalledOnce();
  });

  it("calls processGmailMessageForCandidates for financial-sender messages", async () => {
    primeHappyPath();
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "H0", messagesTotal: 1 });
    vi.mocked(listGmailMessages).mockResolvedValue({
      messages: [{ id: "m3", threadId: "t3" }],
      nextPageToken: null,
      resultSizeEstimate: 1,
    });
    vi.mocked(getGmailMessageMetadata).mockResolvedValue({
      id: "m3",
      threadId: "t3",
      historyId: "H1",
      internalDate: "1700000000000",
      headers: { From: "alerts@hdfcbank.com", Subject: "Debit Alert", Date: "Mon, 1 Jan 2026 10:00:00 +0000" },
    });
    vi.mocked(getGmailMessageText).mockResolvedValue({ text: "Your account was debited INR 500.", truncated: false });

    await syncGmailMessages(makeCtx());

    expect(processGmailMessageForCandidates).toHaveBeenCalledOnce();
    const call = vi.mocked(processGmailMessageForCandidates).mock.calls[0]!;
    expect(call[1].messageId).toBe("m3");
    expect(call[1].senderAddress).toBe("alerts@hdfcbank.com");
    expect(call[1].bodyText).toBe("Your account was debited INR 500.");
    expect(call[1].bodyTruncated).toBe(false);
  });

  it("threads getGmailMessageText's real truncated signal through to processGmailMessageForCandidates (Prompt 7 fix: body_truncated was previously dead code for every real message)", async () => {
    primeHappyPath();
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "H0", messagesTotal: 1 });
    vi.mocked(listGmailMessages).mockResolvedValue({
      messages: [{ id: "m-truncated", threadId: "t-truncated" }],
      nextPageToken: null,
      resultSizeEstimate: 1,
    });
    vi.mocked(getGmailMessageMetadata).mockResolvedValue({
      id: "m-truncated",
      threadId: "t-truncated",
      historyId: "H1",
      internalDate: "1700000000000",
      headers: { From: "alerts@hdfcbank.com", Subject: "Debit Alert", Date: "Mon, 1 Jan 2026 10:00:00 +0000" },
    });
    // Simulates getGmailMessageText's own MAX_BODY_CHARS cap having already
    // fired: text.length alone can never reveal this downstream, which was
    // exactly the bug — this must be threaded as its own field.
    vi.mocked(getGmailMessageText).mockResolvedValue({ text: "Your account was debited INR 500.", truncated: true });

    await syncGmailMessages(makeCtx());

    expect(processGmailMessageForCandidates).toHaveBeenCalledOnce();
    const call = vi.mocked(processGmailMessageForCandidates).mock.calls[0]!;
    expect(call[1].bodyTruncated).toBe(true);
  });

  it("counts inserted candidates in candidatesFound", async () => {
    primeHappyPath();
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "H0", messagesTotal: 1 });
    vi.mocked(listGmailMessages).mockResolvedValue({
      messages: [{ id: "m4", threadId: "t4" }],
      nextPageToken: null,
      resultSizeEstimate: 1,
    });
    vi.mocked(getGmailMessageMetadata).mockResolvedValue({
      id: "m4",
      threadId: "t4",
      historyId: "H1",
      internalDate: "1700000000000",
      headers: { From: "alerts@hdfcbank.com", Subject: "Debit Alert", Date: "Mon, 1 Jan 2026 10:00:00 +0000" },
    });
    // Simulate a new candidate inserted
    vi.mocked(processGmailMessageForCandidates).mockResolvedValue({
      status: "inserted",
      candidate: { id: "gc-1" } as never,
    });

    const result = await syncGmailMessages(makeCtx());

    expect(result.candidatesFound).toBe(1);
    const releaseArg = vi.mocked(releaseGmailSyncLock).mock.calls[0]![3];
    expect(releaseArg.candidatesFoundLastSync).toBe(1);
  });

  it("swallows individual message extraction errors and continues", async () => {
    primeHappyPath();
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "H0", messagesTotal: 1 });
    vi.mocked(listGmailMessages).mockResolvedValue({
      messages: [
        { id: "m-fail", threadId: "t-fail" },
        { id: "m-ok", threadId: "t-ok" },
      ],
      nextPageToken: null,
      resultSizeEstimate: 2,
    });
    vi.mocked(getGmailMessageMetadata)
      .mockRejectedValueOnce(new Error("API error on first message"))
      .mockResolvedValueOnce({
        id: "m-ok",
        threadId: "t-ok",
        historyId: "H1",
        internalDate: "1700000000000",
        headers: { From: "alerts@hdfcbank.com", Subject: "OK", Date: "Mon, 1 Jan 2026 10:00:00 +0000" },
      });
    vi.mocked(processGmailMessageForCandidates).mockResolvedValue({
      status: "inserted",
      candidate: { id: "gc-2" } as never,
    });

    const result = await syncGmailMessages(makeCtx());

    // Sync must complete despite the first message failing
    expect(result.status).toBe("completed");
    expect(result.candidatesFound).toBe(1);
  });

  it("result includes candidatesFound:0 for all early-return paths", async () => {
    vi.mocked(getGmailConnection).mockResolvedValue(null);
    const r1 = await syncGmailMessages(makeCtx());
    expect(r1.candidatesFound).toBe(0);

    vi.mocked(getGmailConnection).mockResolvedValue(connectedStatus());
    vi.mocked(acquireGmailSyncLock).mockResolvedValue(false);
    const r2 = await syncGmailMessages(makeCtx());
    expect(r2.candidatesFound).toBe(0);
  });

  it("deduplicates message IDs before extraction pass", async () => {
    // A history window that returns the same message ID twice (ADDED + LABEL_ADDED).
    primeHappyPath();
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "H0", messagesTotal: 1 });
    vi.mocked(listGmailMessages).mockResolvedValue({
      messages: [
        { id: "m-dup", threadId: "t1" },
        { id: "m-dup", threadId: "t1" }, // duplicate
        { id: "m-unique", threadId: "t2" },
      ],
      nextPageToken: null,
      resultSizeEstimate: 3,
    });
    vi.mocked(getGmailMessageMetadata)
      .mockResolvedValueOnce({
        id: "m-dup",
        threadId: "t1",
        historyId: "H1",
        internalDate: "1700000000000",
        headers: { From: "HDFC Bank <alerts@hdfcbank.com>", Subject: "Alert", Date: "Mon, 1 Jan 2026 10:00:00 +0000" },
      })
      .mockResolvedValueOnce({
        id: "m-unique",
        threadId: "t2",
        historyId: "H1",
        internalDate: "1700000000000",
        headers: { From: "alerts@icicibank.com", Subject: "Alert2", Date: "Mon, 1 Jan 2026 10:00:00 +0000" },
      });

    await syncGmailMessages(makeCtx());

    // metadata must be called exactly twice (deduplicated from 3 → 2)
    expect(getGmailMessageMetadata).toHaveBeenCalledTimes(2);
    const calledIds = vi.mocked(getGmailMessageMetadata).mock.calls.map((c) => c[1]);
    expect(calledIds).toEqual(["m-dup", "m-unique"]);
  });

  it("caps extraction at EXTRACTION_PASS_MAX (200) even when more IDs present", async () => {
    primeHappyPath();
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "H0", messagesTotal: 1 });
    // Generate 250 unique message IDs.
    const manyIds = Array.from({ length: 250 }, (_, i) => ({ id: `msg-${i}`, threadId: "t0" }));
    vi.mocked(listGmailMessages).mockResolvedValue({
      messages: manyIds,
      nextPageToken: null,
      resultSizeEstimate: 250,
    });
    // metadata always returns a non-financial sender so body is never fetched.
    vi.mocked(getGmailMessageMetadata).mockResolvedValue({
      id: "x",
      threadId: "t0",
      historyId: "H1",
      internalDate: "1700000000000",
      headers: { From: "noreply@github.com", Subject: "Build failed", Date: "Mon, 1 Jan 2026 10:00:00 +0000" },
    });

    await syncGmailMessages(makeCtx());

    // Only 200 metadata calls, not 250.
    expect(getGmailMessageMetadata).toHaveBeenCalledTimes(200);
  });
});

// ---------------------------------------------------------------------------
// Message-attempt tracking: liveness hardening (dead-letter/quarantine)
// ---------------------------------------------------------------------------

describe("syncGmailMessages — message attempt tracking (liveness hardening)", () => {
  it("quarantines a message that throws every time, after the bounded retry limit, and never silently drops it", async () => {
    primeHappyPath();
    const store = makeAttemptsStore();
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "H0", messagesTotal: 1 });
    vi.mocked(listGmailMessages).mockResolvedValue({
      messages: [{ id: "m-poison", threadId: "t-poison" }],
      nextPageToken: null,
      resultSizeEstimate: 1,
    });
    vi.mocked(getGmailMessageMetadata).mockRejectedValue(new Error("stuck"));

    for (let attempt = 1; attempt <= GMAIL_SYNC_MESSAGE_MAX_ATTEMPTS; attempt++) {
      const result = await syncGmailMessages(makeCtx());
      // A single bad message must never abort the whole sync.
      expect(result.status).toBe("completed");
      expect(store.get("m-poison")?.attempts).toBe(attempt);
      if (attempt < GMAIL_SYNC_MESSAGE_MAX_ATTEMPTS) {
        expect(store.get("m-poison")?.status).toBe("failed");
        expect(result.messagesQuarantined).toBe(0);
      } else {
        expect(store.get("m-poison")?.status).toBe("quarantined");
        expect(result.messagesQuarantined).toBe(1);
      }
    }

    // Next run: Gmail still lists the same message (nothing removed it from
    // the mailbox), but it must be skipped WITHOUT another API call — bounded
    // retry means it is never retried automatically once quarantined.
    vi.mocked(getGmailMessageMetadata).mockClear();
    const after = await syncGmailMessages(makeCtx());
    expect(getGmailMessageMetadata).not.toHaveBeenCalled();
    expect(after.messagesQuarantined).toBe(1);
    expect(after.status).toBe("completed");

    // Never silently dropped: still present with a recorded reason, not
    // just absent from view.
    const row = store.get("m-poison");
    expect(row?.status).toBe("quarantined");
    expect(row?.last_error_category).toBeTruthy();
    // Never the raw error message/body — only a safe category/detail.
    expect(row?.last_error_detail).not.toMatch(/stuck/i);
  });

  it("does not quarantine a message that fails once but succeeds on a later attempt", async () => {
    primeHappyPath();
    const store = makeAttemptsStore();
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "H0", messagesTotal: 1 });
    vi.mocked(listGmailMessages).mockResolvedValue({
      messages: [{ id: "m-transient", threadId: "t-transient" }],
      nextPageToken: null,
      resultSizeEstimate: 1,
    });
    vi.mocked(getGmailMessageMetadata)
      .mockRejectedValueOnce(new Error("transient blip"))
      .mockResolvedValue({
        id: "m-transient",
        threadId: "t-transient",
        historyId: "H1",
        internalDate: "1700000000000",
        headers: { From: "alerts@hdfcbank.com", Subject: "Alert", Date: "Mon, 1 Jan 2026 10:00:00 +0000" },
      });
    vi.mocked(processGmailMessageForCandidates).mockResolvedValue({
      status: "inserted",
      candidate: { id: "gc-transient" } as never,
    });

    // Run 1: fails once — recorded, not yet quarantined (well under the cap).
    const first = await syncGmailMessages(makeCtx());
    expect(first.messagesQuarantined).toBe(0);
    expect(store.get("m-transient")?.status).toBe("failed");
    expect(store.get("m-transient")?.attempts).toBe(1);

    // Run 2: succeeds — resolved (row cleared), never quarantined.
    const second = await syncGmailMessages(makeCtx());
    expect(second.messagesQuarantined).toBe(0);
    expect(second.candidatesFound).toBe(1);
    expect(store.has("m-transient")).toBe(false);
  });

  it("does not spend retry budget on a Gmail rate limit (environmental, not a property of the message), but tracks it as a separate, independently-bounded streak (AppSec Bug A fix)", async () => {
    primeHappyPath();
    const store = makeAttemptsStore();
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "H0", messagesTotal: 1 });
    vi.mocked(listGmailMessages).mockResolvedValue({
      messages: [{ id: "m-rl", threadId: "t-rl" }],
      nextPageToken: null,
      resultSizeEstimate: 1,
    });
    vi.mocked(getGmailMessageMetadata).mockRejectedValue(
      new (GmailRateLimitError as new (s: number) => Error)(30),
    );

    const result = await syncGmailMessages(makeCtx());

    // Rate limiting aborts the whole sync (existing top-level handling),
    // not just this one message.
    expect(result.status).toBe("rate_limited");
    // Processing-attempt budget NOT consumed for an environmental failure.
    expect(store.get("m-rl")?.attempts).toBe(0);
    // But, unlike a bare revert, a row persists tracking the CONSECUTIVE
    // rate-limit-abort streak, so a chronically-rate-limited message can
    // eventually be resolved instead of reverting forever.
    expect(store.get("m-rl")?.consecutive_rate_limit_aborts).toBe(1);
    expect(store.get("m-rl")?.status).toBe("failed");
  });

  it("quarantines a message whose rate-limit abort streak alone reaches its own bound, unblocking every message listed after it — WITHOUT consuming any of the ordinary processing-attempt budget (AppSec Bug A fix)", async () => {
    primeHappyPath();
    const store = makeAttemptsStore();
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "H0", messagesTotal: 1 });
    vi.mocked(listGmailMessages).mockResolvedValue({
      messages: [{ id: "m-chronic-rl", threadId: "t-rl" }],
      nextPageToken: null,
      resultSizeEstimate: 1,
    });
    vi.mocked(getGmailMessageMetadata).mockRejectedValue(
      new (GmailRateLimitError as new (s: number) => Error)(30),
    );

    // Separate runs, each hitting the rate limit on the SAME message first.
    for (let i = 1; i < GMAIL_SYNC_MESSAGE_MAX_RATE_LIMIT_ABORTS; i++) {
      const result = await syncGmailMessages(makeCtx());
      expect(result.status).toBe("rate_limited");
      expect(store.get("m-chronic-rl")?.consecutive_rate_limit_aborts).toBe(i);
      expect(store.get("m-chronic-rl")?.status).toBe("failed");
      expect(store.get("m-chronic-rl")?.attempts).toBe(0);
    }

    // The Nth consecutive abort reaches the bound: quarantined instead of
    // reverting forever, and THIS run no longer aborts — resolved within a
    // bounded number of runs, with zero processing-attempt budget ever spent.
    const finalResult = await syncGmailMessages(makeCtx());
    expect(finalResult.status).toBe("completed");
    expect(finalResult.messagesQuarantined).toBe(1);
    expect(store.get("m-chronic-rl")?.status).toBe("quarantined");
    expect(store.get("m-chronic-rl")?.consecutive_rate_limit_aborts).toBe(GMAIL_SYNC_MESSAGE_MAX_RATE_LIMIT_ABORTS);
    expect(store.get("m-chronic-rl")?.attempts).toBe(0);

    // Now permanently neutralized: future runs skip it without another API call.
    vi.mocked(getGmailMessageMetadata).mockClear();
    const after = await syncGmailMessages(makeCtx());
    expect(getGmailMessageMetadata).not.toHaveBeenCalled();
    expect(after.status).toBe("completed");
    expect(after.messagesQuarantined).toBe(1);
  });

  it("a persistently rate-limited message no longer blocks OTHER messages in the same batch once its own streak is quarantined mid-run (AppSec Bug A fix)", async () => {
    primeHappyPath();
    const store = makeAttemptsStore();
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "H0", messagesTotal: 2 });
    vi.mocked(listGmailMessages).mockResolvedValue({
      messages: [
        { id: "m-chronic-rl2", threadId: "t-rl2" },
        { id: "m-after", threadId: "t-after" },
      ],
      nextPageToken: null,
      resultSizeEstimate: 2,
    });
    // Pre-seed the streak one abort away from its own cap, so quarantine
    // happens WITHIN this single run, before the second message is reached.
    store.set("m-chronic-rl2", {
      gmail_message_id: "m-chronic-rl2",
      gmail_thread_id: "t-rl2",
      sender_domain: null,
      attempts: 0,
      consecutive_rate_limit_aborts: GMAIL_SYNC_MESSAGE_MAX_RATE_LIMIT_ABORTS - 1,
      status: "failed",
      last_error_category: "rate_limited",
      last_error_detail: null,
      quarantined_at: null,
    });
    vi.mocked(getGmailMessageMetadata).mockImplementation(async (_token: string, id: string) => {
      if (id === "m-chronic-rl2") throw new (GmailRateLimitError as new (s: number) => Error)(30);
      return {
        id,
        threadId: "t-after",
        historyId: "H1",
        internalDate: "1700000000000",
        headers: { From: "alerts@hdfcbank.com", Subject: "Alert", Date: "Mon, 1 Jan 2026 10:00:00 +0000" },
      };
    });

    const result = await syncGmailMessages(makeCtx());

    // The chronic blocker is quarantined mid-run, and the run CONTINUES to
    // the second message instead of aborting the whole batch.
    expect(store.get("m-chronic-rl2")?.status).toBe("quarantined");
    expect(getGmailMessageMetadata).toHaveBeenCalledWith("tok", "m-after", expect.any(Array));
    expect(result.status).toBe("completed");
    expect(result.messagesQuarantined).toBe(1);
  });

  it("quarantining a message does not change the history cursor's own advancement", async () => {
    primeHappyPath();
    const store = makeAttemptsStore();
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "H0", messagesTotal: 1 });
    vi.mocked(listGmailMessages).mockResolvedValue({
      messages: [{ id: "m-poison2", threadId: "t2" }],
      nextPageToken: null,
      resultSizeEstimate: 1,
    });
    vi.mocked(getGmailMessageMetadata).mockRejectedValue(new Error("stuck"));

    let result = await syncGmailMessages(makeCtx());
    for (let i = 1; i < GMAIL_SYNC_MESSAGE_MAX_ATTEMPTS; i++) {
      result = await syncGmailMessages(makeCtx());
    }

    expect(store.get("m-poison2")?.status).toBe("quarantined");
    // Cursor correctness is unaffected by message-level quarantine: the
    // initial scan still completed and the pre-listing cursor still advances.
    expect(result.status).toBe("completed");
    expect(result.newHistoryId).toBe("H0");
  });

  it("batches the attempt-row lookup for the whole extraction pass into one call", async () => {
    primeHappyPath();
    makeAttemptsStore();
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "H0", messagesTotal: 2 });
    vi.mocked(listGmailMessages).mockResolvedValue({
      messages: [
        { id: "m-a", threadId: "ta" },
        { id: "m-b", threadId: "tb" },
      ],
      nextPageToken: null,
      resultSizeEstimate: 2,
    });

    await syncGmailMessages(makeCtx());

    expect(listGmailSyncMessageAttempts).toHaveBeenCalledTimes(1);
    expect(vi.mocked(listGmailSyncMessageAttempts).mock.calls[0]![2]).toEqual(["m-a", "m-b"]);
  });

  it("quarantines a prior run's STALLED attempt (never threw, never resolved) without making another API call — the literal scenario the mechanism exists to fix", async () => {
    primeHappyPath();
    const store = makeAttemptsStore();
    // Simulates a prior run that was killed mid-attempt by a platform
    // execution-duration limit: the durable pre-commit write happened
    // (attempts reached the cap) but no outcome was ever recorded, because
    // the message stalled without throwing rather than failing and being
    // caught. status is still 'in_progress' — NOT 'failed'. This is the one
    // untested branch that matters most: it must be detected and
    // quarantined WITHOUT retrying (no new Gmail API call for this id).
    store.set("m-stalled", {
      gmail_message_id: "m-stalled",
      gmail_thread_id: null,
      sender_domain: null,
      attempts: GMAIL_SYNC_MESSAGE_MAX_ATTEMPTS,
      consecutive_rate_limit_aborts: 0,
      status: "in_progress",
      last_error_category: null,
      last_error_detail: null,
      quarantined_at: null,
    });
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "H0", messagesTotal: 1 });
    vi.mocked(listGmailMessages).mockResolvedValue({
      messages: [{ id: "m-stalled", threadId: "t-stalled" }],
      nextPageToken: null,
      resultSizeEstimate: 1,
    });

    const result = await syncGmailMessages(makeCtx());

    // Never retried: no Gmail API call at all for the stalled message —
    // this is what restores liveness for a cause that never throws.
    expect(getGmailMessageMetadata).not.toHaveBeenCalled();
    expect(getGmailMessageText).not.toHaveBeenCalled();
    expect(beginGmailSyncMessageAttempt).not.toHaveBeenCalled();
    expect(quarantineStalledGmailSyncMessageAttempt).toHaveBeenCalledWith(
      expect.anything(),
      "user-1",
      "m-stalled",
      "attempt_budget_exhausted_without_result",
    );
    expect(result.messagesQuarantined).toBe(1);
    expect(result.status).toBe("completed");

    const row = store.get("m-stalled");
    expect(row?.status).toBe("quarantined");
    expect(row?.last_error_category).toBe("attempt_budget_exhausted_without_result");
    // attempts/quarantined_at are populated by quarantineStalledGmailSyncMessageAttempt's
    // own (untouched-by-the-test-fake) field set — the fake only updates
    // status/category/quarantined_at, matching the real repo function's contract.
  });

  it("durably pre-commits the attempt BEFORE calling the Gmail API for that message — not just that both eventually get called", async () => {
    primeHappyPath();
    makeAttemptsStore();
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "H0", messagesTotal: 2 });
    vi.mocked(listGmailMessages).mockResolvedValue({
      messages: [
        { id: "m-order-a", threadId: "ta" },
        { id: "m-order-b", threadId: "tb" },
      ],
      nextPageToken: null,
      resultSizeEstimate: 2,
    });

    await syncGmailMessages(makeCtx());

    // For EACH message, the durable pre-commit must happen before any Gmail
    // API call for that same message — this ordering is what gives liveness
    // back even when the API call itself is what stalls and the whole
    // invocation gets killed before a result is ever known.
    const beginOrderByMessage = new Map(
      vi.mocked(beginGmailSyncMessageAttempt).mock.calls.map((call, i) => [
        call[2],
        vi.mocked(beginGmailSyncMessageAttempt).mock.invocationCallOrder[i]!,
      ]),
    );
    const metaOrderByMessage = new Map(
      vi.mocked(getGmailMessageMetadata).mock.calls.map((call, i) => [
        call[1],
        vi.mocked(getGmailMessageMetadata).mock.invocationCallOrder[i]!,
      ]),
    );
    expect(beginOrderByMessage.size).toBe(2);
    expect(metaOrderByMessage.size).toBe(2);
    for (const messageId of ["m-order-a", "m-order-b"]) {
      expect(beginOrderByMessage.get(messageId)).toBeLessThan(metaOrderByMessage.get(messageId)!);
    }
  });
});

// ---------------------------------------------------------------------------
// Application-layer wrappers: requeueQuarantinedGmailMessage / listQuarantinedGmailMessages
// ---------------------------------------------------------------------------

describe("requeueQuarantinedGmailMessage / listQuarantinedGmailMessages — application-layer wrappers", () => {
  it("requeueQuarantinedGmailMessage forwards ctx.serviceRoleSupabase/ctx.userId and passes through the infra result", async () => {
    const ctx = makeCtx();
    vi.mocked(requeueGmailSyncMessageAttempt).mockResolvedValue(true);

    const result = await requeueQuarantinedGmailMessage(ctx, "m-quarantined");

    expect(result).toBe(true);
    expect(requeueGmailSyncMessageAttempt).toHaveBeenCalledWith(ctx.serviceRoleSupabase, "user-1", "m-quarantined");
  });

  it("requeueQuarantinedGmailMessage returns false (not an error) for a message id that was never quarantined", async () => {
    const ctx = makeCtx();
    vi.mocked(requeueGmailSyncMessageAttempt).mockResolvedValue(false);

    const result = await requeueQuarantinedGmailMessage(ctx, "m-never-quarantined");

    expect(result).toBe(false);
    expect(requeueGmailSyncMessageAttempt).toHaveBeenCalledWith(
      ctx.serviceRoleSupabase,
      "user-1",
      "m-never-quarantined",
    );
  });

  it("requeueQuarantinedGmailMessage always forwards the calling ctx's own userId, never a cached/hardcoded one", async () => {
    vi.mocked(requeueGmailSyncMessageAttempt).mockResolvedValue(true);
    const ctxA = { ...makeCtx(), userId: "user-A" };
    const ctxB = { ...makeCtx(), userId: "user-B" };

    await requeueQuarantinedGmailMessage(ctxA, "m-shared-id");
    await requeueQuarantinedGmailMessage(ctxB, "m-shared-id");

    expect(requeueGmailSyncMessageAttempt).toHaveBeenNthCalledWith(1, ctxA.serviceRoleSupabase, "user-A", "m-shared-id");
    expect(requeueGmailSyncMessageAttempt).toHaveBeenNthCalledWith(2, ctxB.serviceRoleSupabase, "user-B", "m-shared-id");
  });

  it("listQuarantinedGmailMessages forwards ctx.serviceRoleSupabase/ctx.userId and the default limit, and passes through the infra result", async () => {
    const ctx = makeCtx();
    const rows = [{ id: "a1" }] as never;
    vi.mocked(listQuarantinedGmailSyncMessageAttempts).mockResolvedValue(rows);

    const result = await listQuarantinedGmailMessages(ctx);

    expect(result).toBe(rows);
    expect(listQuarantinedGmailSyncMessageAttempts).toHaveBeenCalledWith(ctx.serviceRoleSupabase, "user-1", 50);
  });

  it("listQuarantinedGmailMessages forwards a custom limit", async () => {
    const ctx = makeCtx();
    vi.mocked(listQuarantinedGmailSyncMessageAttempts).mockResolvedValue([]);

    await listQuarantinedGmailMessages(ctx, 10);

    expect(listQuarantinedGmailSyncMessageAttempts).toHaveBeenCalledWith(ctx.serviceRoleSupabase, "user-1", 10);
  });

  it("listQuarantinedGmailMessages always forwards the calling ctx's own userId, never a cached/hardcoded one", async () => {
    vi.mocked(listQuarantinedGmailSyncMessageAttempts).mockResolvedValue([]);
    const ctxA = { ...makeCtx(), userId: "user-A" };
    const ctxB = { ...makeCtx(), userId: "user-B" };

    await listQuarantinedGmailMessages(ctxA);
    await listQuarantinedGmailMessages(ctxB);

    expect(listQuarantinedGmailSyncMessageAttempts).toHaveBeenNthCalledWith(1, ctxA.serviceRoleSupabase, "user-A", 50);
    expect(listQuarantinedGmailSyncMessageAttempts).toHaveBeenNthCalledWith(2, ctxB.serviceRoleSupabase, "user-B", 50);
  });
});

// ---------------------------------------------------------------------------
// Phase 4 residual-risk verification (Prompt 7): independent scenario checks
// ---------------------------------------------------------------------------

describe("syncGmailMessages — Phase 4 residual-risk verification (Prompt 7)", () => {
  /** Models persistGmailCandidate's real idempotency: one candidate row per message id, ever. */
  function makeIdempotentCandidateStore() {
    const candidates = new Map<string, { id: string }>();
    vi.mocked(processGmailMessageForCandidates).mockImplementation(async (_ctx, evidence) => {
      const existing = candidates.get(evidence.messageId);
      if (existing) {
        return { status: "updated_pending", candidate: { id: existing.id } as never };
      }
      const id = `cand-${evidence.messageId}`;
      candidates.set(evidence.messageId, { id });
      return { status: "inserted", candidate: { id } as never };
    });
    return candidates;
  }

  it("scenario 2 — crash AFTER persistence commits but BEFORE the attempt ledger row is cleared: a retry re-runs extraction+persistence from scratch but never creates a second candidate", async () => {
    primeHappyPath();
    const store = makeAttemptsStore();
    const candidates = makeIdempotentCandidateStore();
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "H0", messagesTotal: 1 });
    vi.mocked(listGmailMessages).mockResolvedValue({
      messages: [{ id: "m-crash-after-persist", threadId: "t1" }],
      nextPageToken: null,
      resultSizeEstimate: 1,
    });
    vi.mocked(getGmailMessageMetadata).mockResolvedValue({
      id: "m-crash-after-persist",
      threadId: "t1",
      historyId: "H1",
      internalDate: "1700000000000",
      headers: { From: "alerts@hdfcbank.com", Subject: "Alert", Date: "Mon, 1 Jan 2026 10:00:00 +0000" },
    });

    // Simulates the crash: the durable pre-commit happened (attempts=1,
    // in_progress) and persistence had ALREADY committed (reflected below
    // in `candidates`) before resolveGmailSyncMessageAttempt ever ran —
    // the process died in between those two writes.
    store.set("m-crash-after-persist", {
      gmail_message_id: "m-crash-after-persist",
      gmail_thread_id: null,
      sender_domain: null,
      attempts: 1,
      consecutive_rate_limit_aborts: 0,
      status: "in_progress",
      last_error_category: null,
      last_error_detail: null,
      quarantined_at: null,
    });
    candidates.set("m-crash-after-persist", { id: "cand-m-crash-after-persist" });

    const result = await syncGmailMessages(makeCtx());

    // A stale in_progress row below the quarantine cap is retried
    // normally — re-running metadata/body/extraction/persistence from
    // scratch (NOT detected/short-circuited as a stalled attempt, since
    // that path only applies once attempts >= the cap).
    expect(processGmailMessageForCandidates).toHaveBeenCalledTimes(1);
    expect(candidates.size).toBe(1); // still exactly one candidate — not two
    expect(store.has("m-crash-after-persist")).toBe(false); // cleared after the successful retry
    expect(result.status).toBe("completed");
    expect(result.messagesQuarantined).toBe(0);
  });

  it("scenario 4 — a concurrent duplicate invocation is blocked by the lease BEFORE the message-attempts ledger is touched at all", async () => {
    vi.mocked(getGmailConnection).mockResolvedValue(connectedStatus());
    vi.mocked(acquireGmailSyncLock).mockResolvedValue(false);

    const result = await syncGmailMessages(makeCtx());

    expect(result.status).toBe("skipped_concurrent");
    expect(beginGmailSyncMessageAttempt).not.toHaveBeenCalled();
    expect(listGmailSyncMessageAttempts).not.toHaveBeenCalled();
  });

  it("scenario 5 (extended) — stays quarantined across at least TWO further sync runs (not just one) and never makes another API call for it", async () => {
    primeHappyPath();
    const store = makeAttemptsStore();
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "H0", messagesTotal: 1 });
    vi.mocked(listGmailMessages).mockResolvedValue({
      messages: [{ id: "m-poison-long", threadId: "t-poison" }],
      nextPageToken: null,
      resultSizeEstimate: 1,
    });
    vi.mocked(getGmailMessageMetadata).mockRejectedValue(new Error("stuck"));

    for (let attempt = 1; attempt <= GMAIL_SYNC_MESSAGE_MAX_ATTEMPTS; attempt++) {
      await syncGmailMessages(makeCtx());
    }
    expect(store.get("m-poison-long")?.status).toBe("quarantined");
    expect(store.get("m-poison-long")?.attempts).toBe(GMAIL_SYNC_MESSAGE_MAX_ATTEMPTS);

    vi.mocked(getGmailMessageMetadata).mockClear();
    const runPlus1 = await syncGmailMessages(makeCtx());
    expect(getGmailMessageMetadata).not.toHaveBeenCalled();
    expect(runPlus1.messagesQuarantined).toBe(1);

    const runPlus2 = await syncGmailMessages(makeCtx());
    expect(getGmailMessageMetadata).not.toHaveBeenCalled();
    expect(runPlus2.messagesQuarantined).toBe(1);
    expect(store.get("m-poison-long")?.attempts).toBe(GMAIL_SYNC_MESSAGE_MAX_ATTEMPTS); // never incremented further
  });

  it("scenario 6 — a message quarantined in a PRIOR run does not block a valid message processed in the SAME batch", async () => {
    primeHappyPath();
    const store = makeAttemptsStore();
    store.set("m-already-quarantined", {
      gmail_message_id: "m-already-quarantined",
      gmail_thread_id: "t-q",
      sender_domain: "unknown.test",
      attempts: GMAIL_SYNC_MESSAGE_MAX_ATTEMPTS,
      consecutive_rate_limit_aborts: 0,
      status: "quarantined",
      last_error_category: "extraction_error",
      last_error_detail: "Error",
      quarantined_at: "2026-01-01T00:00:00Z",
    });
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "H0", messagesTotal: 2 });
    vi.mocked(listGmailMessages).mockResolvedValue({
      messages: [
        { id: "m-already-quarantined", threadId: "t-q" },
        { id: "m-fresh-valid", threadId: "t-v" },
      ],
      nextPageToken: null,
      resultSizeEstimate: 2,
    });
    vi.mocked(getGmailMessageMetadata).mockResolvedValue({
      id: "m-fresh-valid",
      threadId: "t-v",
      historyId: "H1",
      internalDate: "1700000000000",
      headers: { From: "alerts@hdfcbank.com", Subject: "Alert", Date: "Mon, 1 Jan 2026 10:00:00 +0000" },
    });
    vi.mocked(processGmailMessageForCandidates).mockResolvedValue({ status: "inserted", candidate: { id: "c1" } as never });

    const result = await syncGmailMessages(makeCtx());

    expect(getGmailMessageMetadata).toHaveBeenCalledTimes(1);
    expect(getGmailMessageMetadata).toHaveBeenCalledWith("tok", "m-fresh-valid", ["From", "Subject", "Date"]);
    expect(result.candidatesFound).toBe(1);
    expect(result.messagesQuarantined).toBe(1); // the already-quarantined one, counted, never retried
    expect(result.status).toBe("completed");
  });

  it("scenario 7 — an expired history cursor falls back to a bounded initial rescan, and a message quarantined under the OLD cursor stays quarantined rather than un-quarantining itself", async () => {
    primeHappyPath();
    const store = makeAttemptsStore();
    store.set("m-quarantined-before-reset", {
      gmail_message_id: "m-quarantined-before-reset",
      gmail_thread_id: null,
      sender_domain: null,
      attempts: GMAIL_SYNC_MESSAGE_MAX_ATTEMPTS,
      consecutive_rate_limit_aborts: 0,
      status: "quarantined",
      last_error_category: "extraction_error",
      last_error_detail: "Error",
      quarantined_at: "2026-01-01T00:00:00Z",
    });
    vi.mocked(listGmailHistory).mockRejectedValue(new (GmailHistoryExpiredError as new (m?: string) => Error)());
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "H-NEW", messagesTotal: 2 });
    vi.mocked(listGmailMessages).mockResolvedValue({
      messages: [
        { id: "m-quarantined-before-reset", threadId: "t1" }, // still present in the mailbox
        { id: "m-new-after-reset", threadId: "t2" },
      ],
      nextPageToken: null,
      resultSizeEstimate: 2,
    });
    vi.mocked(getGmailMessageMetadata).mockResolvedValue({
      id: "m-new-after-reset",
      threadId: "t2",
      historyId: "H1",
      internalDate: "1700000000000",
      headers: { From: "alerts@hdfcbank.com", Subject: "Alert", Date: "Mon, 1 Jan 2026 10:00:00 +0000" },
    });
    vi.mocked(processGmailMessageForCandidates).mockResolvedValue({ status: "inserted", candidate: { id: "c1" } as never });

    const result = await syncGmailMessages(
      makeCtx({ history_id: "stale-cursor", revoked_at: null, last_sync_at: null }),
    );

    expect(result.status).toBe("completed");
    expect(result.newHistoryId).toBe("H-NEW"); // the rescan's own cursor, from runInitialScan
    expect(getGmailMessageMetadata).toHaveBeenCalledTimes(1);
    expect(getGmailMessageMetadata).toHaveBeenCalledWith("tok", "m-new-after-reset", ["From", "Subject", "Date"]);
    expect(store.get("m-quarantined-before-reset")?.status).toBe("quarantined"); // unchanged
    expect(result.messagesQuarantined).toBe(1);
    expect(result.candidatesFound).toBe(1);
  });

  it("scenario 8 — reconnection with no cursor at all (historyId null: first sync, or after a long-outage) uses the initial scan directly, and a stale quarantined message does not block fresh processing", async () => {
    primeHappyPath();
    const store = makeAttemptsStore();
    store.set("m-stale-quarantine", {
      gmail_message_id: "m-stale-quarantine",
      gmail_thread_id: null,
      sender_domain: null,
      attempts: GMAIL_SYNC_MESSAGE_MAX_ATTEMPTS,
      consecutive_rate_limit_aborts: 0,
      status: "quarantined",
      last_error_category: "extraction_error",
      last_error_detail: "Error",
      quarantined_at: "2025-06-01T00:00:00Z",
    });
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "H-FIRST", messagesTotal: 2 });
    vi.mocked(listGmailMessages).mockResolvedValue({
      messages: [
        { id: "m-stale-quarantine", threadId: "t1" },
        { id: "m-after-outage", threadId: "t2" },
      ],
      nextPageToken: null,
      resultSizeEstimate: 2,
    });
    vi.mocked(getGmailMessageMetadata).mockResolvedValue({
      id: "m-after-outage",
      threadId: "t2",
      historyId: "H1",
      internalDate: "1700000000000",
      headers: { From: "alerts@hdfcbank.com", Subject: "Alert", Date: "Mon, 1 Jan 2026 10:00:00 +0000" },
    });
    vi.mocked(processGmailMessageForCandidates).mockResolvedValue({ status: "inserted", candidate: { id: "c1" } as never });

    // history_id: null -> syncGmailMessages takes the runInitialScan branch
    // directly; listGmailHistory must never be called.
    const result = await syncGmailMessages(makeCtx({ history_id: null, revoked_at: null, last_sync_at: null }));

    expect(listGmailHistory).not.toHaveBeenCalled();
    expect(result.status).toBe("completed");
    expect(getGmailMessageMetadata).toHaveBeenCalledTimes(1);
    expect(getGmailMessageMetadata).toHaveBeenCalledWith("tok", "m-after-outage", ["From", "Subject", "Date"]);
    expect(store.get("m-stale-quarantine")?.status).toBe("quarantined");
    expect(result.candidatesFound).toBe(1);
  });

  it("scenario 9 — requeueQuarantinedGmailMessage gives a quarantined message a FRESH attempt budget on the next sync run, and does not create a duplicate candidate when it then succeeds for the first time", async () => {
    primeHappyPath();
    const store = makeAttemptsStore();
    vi.mocked(requeueGmailSyncMessageAttempt).mockImplementation(async (_client, _userId, id: string) => {
      const existed = store.has(id);
      store.delete(id);
      return existed;
    });
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "H0", messagesTotal: 1 });
    vi.mocked(listGmailMessages).mockResolvedValue({
      messages: [{ id: "m-will-be-requeued", threadId: "t1" }],
      nextPageToken: null,
      resultSizeEstimate: 1,
    });
    vi.mocked(getGmailMessageMetadata).mockRejectedValue(new Error("stuck"));

    // Quarantine across 3 runs — never successfully processed.
    for (let i = 1; i <= GMAIL_SYNC_MESSAGE_MAX_ATTEMPTS; i++) {
      await syncGmailMessages(makeCtx());
    }
    expect(store.get("m-will-be-requeued")?.status).toBe("quarantined");
    expect(processGmailMessageForCandidates).not.toHaveBeenCalled();

    // Operator replay after fixing the root cause.
    const requeued = await requeueQuarantinedGmailMessage(makeCtx(), "m-will-be-requeued");
    expect(requeued).toBe(true);
    expect(store.has("m-will-be-requeued")).toBe(false);

    vi.mocked(getGmailMessageMetadata).mockResolvedValue({
      id: "m-will-be-requeued",
      threadId: "t1",
      historyId: "H1",
      internalDate: "1700000000000",
      headers: { From: "alerts@hdfcbank.com", Subject: "Alert", Date: "Mon, 1 Jan 2026 10:00:00 +0000" },
    });
    vi.mocked(processGmailMessageForCandidates).mockResolvedValue({ status: "inserted", candidate: { id: "c1" } as never });

    const result = await syncGmailMessages(makeCtx());

    expect(result.messagesQuarantined).toBe(0); // not immediately re-quarantined
    expect(result.candidatesFound).toBe(1);
    expect(processGmailMessageForCandidates).toHaveBeenCalledTimes(1); // exactly once — no duplicate candidate
    const beginCallsForMessage = vi
      .mocked(beginGmailSyncMessageAttempt)
      .mock.calls.filter((c) => c[2] === "m-will-be-requeued");
    // The latest begin call (this run, after requeue) starts the budget
    // over at 1 — it does not continue from the old 3.
    expect(beginCallsForMessage[beginCallsForMessage.length - 1]![3]).toBe(1);
    expect(store.has("m-will-be-requeued")).toBe(false); // resolved after success
  });

  it("scenario 10 — FIXED: a Gmail auth error DURING the extraction pass (mid-run disconnect) is special-cased like a rate limit — reverted (never debited from either message's retry budget) and surfaced as auth_error, not swallowed as an ordinary per-message failure (QA Bug B fix)", async () => {
    primeHappyPath();
    const store = makeAttemptsStore();
    vi.mocked(getGmailProfile).mockResolvedValue({ historyId: "H0", messagesTotal: 2 });
    vi.mocked(listGmailMessages).mockResolvedValue({
      messages: [
        { id: "m-never-attempted-1", threadId: "t1" },
        { id: "m-never-attempted-2", threadId: "t2" },
      ],
      nextPageToken: null,
      resultSizeEstimate: 2,
    });
    // Simulates the access token obtained at the top of syncGmailMessages
    // being revoked mid-run (e.g. the user revokes access from their
    // Google account while the sync is in progress): every per-message
    // Gmail API call now fails with GmailAuthError, not just one message's.
    vi.mocked(getGmailMessageMetadata).mockRejectedValue(
      new (GmailAuthError as new (m: string) => Error)("unauthorized"),
    );

    const result = await syncGmailMessages(makeCtx());

    // The run reports the existing connection-level auth_error status
    // (the same one already used when token refresh fails) instead of
    // silently completing as if nothing happened.
    expect(result.status).toBe("auth_error");
    expect(result.error).toMatch(/revoked|unauthorized/i);
    // Neither message — neither of which has anything individually wrong
    // with it — had an attempt consumed for what is an account-level
    // failure: the first message's pre-commit is reverted away entirely.
    expect(store.has("m-never-attempted-1")).toBe(false);
    // The second message is never even reached: the whole pass aborts on
    // the first auth error, exactly like a rate limit does.
    expect(store.has("m-never-attempted-2")).toBe(false);
    expect(result.messagesQuarantined).toBe(0);
  });
});
