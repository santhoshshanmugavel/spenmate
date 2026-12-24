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
  GmailAuthError,
  GmailHistoryExpiredError,
  GmailRateLimitError,
} from "@spencare/domain-infra";
import { processGmailMessageForCandidates } from "./gmailCandidates.js";

import { syncGmailMessages } from "./gmailSync.js";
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
  vi.mocked(getGmailMessageText).mockResolvedValue("Your account has been debited INR 500.");
  vi.mocked(processGmailMessageForCandidates).mockResolvedValue({ status: "skipped", reason: "non_financial" });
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
        expect(key).not.toMatch(/subject|from|body|content|email|message|sender/i);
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
    vi.mocked(getGmailMessageText).mockResolvedValue("Your account was debited INR 500.");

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
    vi.mocked(getGmailMessageText).mockResolvedValue("Your account was debited INR 500.");

    await syncGmailMessages(makeCtx());

    expect(processGmailMessageForCandidates).toHaveBeenCalledOnce();
    const call = vi.mocked(processGmailMessageForCandidates).mock.calls[0]!;
    expect(call[1].messageId).toBe("m3");
    expect(call[1].senderAddress).toBe("alerts@hdfcbank.com");
    expect(call[1].bodyText).toBe("Your account was debited INR 500.");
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
