import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  listGmailSyncMessageAttempts,
  beginGmailSyncMessageAttempt,
  resolveGmailSyncMessageAttempt,
  recordGmailSyncMessageAttemptFailure,
  quarantineStalledGmailSyncMessageAttempt,
  revertGmailSyncMessageAttemptBegin,
  recordGmailSyncMessageRateLimitAbort,
  listQuarantinedGmailSyncMessageAttempts,
  requeueGmailSyncMessageAttempt,
  type GmailSyncMessageAttemptRow,
} from "./gmailSyncMessageAttemptsRepo.js";

/** Build a Supabase-style chainable mock. Each method returns `this` by default;
 *  terminal methods must be overridden per test (mirrors gmailConnectionsRepo.test.ts). */
function makeChain() {
  const chain: Record<string, unknown> = {};
  const noop = () => chain;
  chain.from = vi.fn(noop);
  chain.select = vi.fn(noop);
  chain.upsert = vi.fn(noop);
  chain.update = vi.fn(noop);
  chain.delete = vi.fn(noop);
  chain.eq = vi.fn(noop);
  chain.in = vi.fn(noop);
  chain.order = vi.fn(noop);
  chain.limit = vi.fn(noop);
  return chain;
}

const ROW: GmailSyncMessageAttemptRow = {
  id: "a1",
  user_id: "u1",
  gmail_message_id: "m1",
  gmail_thread_id: "t1",
  sender_domain: "hdfcbank.com",
  attempts: 1,
  consecutive_rate_limit_aborts: 0,
  status: "failed",
  last_error_category: "metadata_fetch_error",
  last_error_detail: "TypeError",
  first_attempt_at: "2026-01-01T00:00:00Z",
  last_attempt_at: "2026-01-01T00:00:00Z",
  quarantined_at: null,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

beforeEach(() => vi.clearAllMocks());

describe("listGmailSyncMessageAttempts", () => {
  it("returns [] without querying when messageIds is empty", async () => {
    const c = makeChain();
    const result = await listGmailSyncMessageAttempts(c as never, "u1", []);
    expect(result).toEqual([]);
    expect(c.from).not.toHaveBeenCalled();
  });

  it("scopes by user_id and filters by the given message ids", async () => {
    const c = makeChain();
    (c.in as ReturnType<typeof vi.fn>).mockResolvedValue({ data: [ROW], error: null });
    const result = await listGmailSyncMessageAttempts(c as never, "u1", ["m1", "m2"]);
    expect(result).toEqual([ROW]);
    expect(c.from).toHaveBeenCalledWith("gmail_sync_message_attempts");
    expect(c.eq).toHaveBeenCalledWith("user_id", "u1");
    expect(c.in).toHaveBeenCalledWith("gmail_message_id", ["m1", "m2"]);
  });

  it("throws on database error", async () => {
    const c = makeChain();
    (c.in as ReturnType<typeof vi.fn>).mockResolvedValue({ data: null, error: { message: "db error" } });
    await expect(listGmailSyncMessageAttempts(c as never, "u1", ["m1"])).rejects.toMatchObject({
      message: "db error",
    });
  });
});

describe("beginGmailSyncMessageAttempt", () => {
  it("upserts attempts/status/last_attempt_at only — omits fields that must survive a conflict update", async () => {
    const c = makeChain();
    (c.upsert as ReturnType<typeof vi.fn>).mockResolvedValue({ error: null });
    await beginGmailSyncMessageAttempt(c as never, "u1", "m1", 2);

    const [payload, opts] = (c.upsert as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(payload).toMatchObject({ user_id: "u1", gmail_message_id: "m1", attempts: 2, status: "in_progress" });
    expect(payload).not.toHaveProperty("first_attempt_at");
    expect(payload).not.toHaveProperty("quarantined_at");
    expect(payload).not.toHaveProperty("gmail_thread_id");
    expect(payload).not.toHaveProperty("sender_domain");
    expect(opts).toEqual({ onConflict: "user_id,gmail_message_id" });
  });

  it("throws on database error", async () => {
    const c = makeChain();
    (c.upsert as ReturnType<typeof vi.fn>).mockResolvedValue({ error: { message: "db error" } });
    await expect(beginGmailSyncMessageAttempt(c as never, "u1", "m1", 1)).rejects.toMatchObject({
      message: "db error",
    });
  });
});

describe("resolveGmailSyncMessageAttempt", () => {
  it("deletes the row scoped to user_id and message id", async () => {
    const c = makeChain();
    (c.eq as ReturnType<typeof vi.fn>).mockReturnValueOnce(c).mockResolvedValueOnce({ error: null });
    await resolveGmailSyncMessageAttempt(c as never, "u1", "m1");
    expect(c.delete).toHaveBeenCalled();
    expect(c.eq).toHaveBeenNthCalledWith(1, "user_id", "u1");
    expect(c.eq).toHaveBeenNthCalledWith(2, "gmail_message_id", "m1");
  });

  it("throws on database error", async () => {
    const c = makeChain();
    (c.eq as ReturnType<typeof vi.fn>).mockReturnValueOnce(c).mockResolvedValueOnce({ error: { message: "db error" } });
    await expect(resolveGmailSyncMessageAttempt(c as never, "u1", "m1")).rejects.toMatchObject({
      message: "db error",
    });
  });
});

describe("recordGmailSyncMessageAttemptFailure", () => {
  it("sets quarantined_at only when status is quarantined, and resets consecutive_rate_limit_aborts to 0 (a genuine attempt/failure breaks any prior rate-limit-abort streak)", async () => {
    const c = makeChain();
    (c.eq as ReturnType<typeof vi.fn>).mockReturnValueOnce(c).mockResolvedValueOnce({ error: null });
    await recordGmailSyncMessageAttemptFailure(c as never, "u1", "m1", {
      attempts: 3,
      status: "quarantined",
      category: "extraction_error",
      detail: "TypeError",
      gmailThreadId: "t1",
      senderDomain: "hdfcbank.com",
    });
    const updateArg = (c.update as ReturnType<typeof vi.fn>).mock.calls[0]![0] as Record<string, unknown>;
    expect(updateArg.status).toBe("quarantined");
    expect(updateArg.attempts).toBe(3);
    expect(updateArg.consecutive_rate_limit_aborts).toBe(0);
    expect(updateArg.last_error_category).toBe("extraction_error");
    expect(updateArg.last_error_detail).toBe("TypeError");
    expect(updateArg.quarantined_at).not.toBeNull();
  });

  it("leaves quarantined_at null for a mere failed (non-terminal) attempt", async () => {
    const c = makeChain();
    (c.eq as ReturnType<typeof vi.fn>).mockReturnValueOnce(c).mockResolvedValueOnce({ error: null });
    await recordGmailSyncMessageAttemptFailure(c as never, "u1", "m1", {
      attempts: 1,
      status: "failed",
      category: "metadata_fetch_error",
      detail: "TypeError",
      gmailThreadId: null,
      senderDomain: null,
    });
    const updateArg = (c.update as ReturnType<typeof vi.fn>).mock.calls[0]![0] as Record<string, unknown>;
    expect(updateArg.status).toBe("failed");
    expect(updateArg.quarantined_at).toBeNull();
  });
});

describe("quarantineStalledGmailSyncMessageAttempt", () => {
  it("flips status to quarantined and records the stall category without touching attempts", async () => {
    const c = makeChain();
    (c.eq as ReturnType<typeof vi.fn>).mockReturnValueOnce(c).mockResolvedValueOnce({ error: null });
    await quarantineStalledGmailSyncMessageAttempt(c as never, "u1", "m1", "attempt_budget_exhausted_without_result");
    const updateArg = (c.update as ReturnType<typeof vi.fn>).mock.calls[0]![0] as Record<string, unknown>;
    expect(updateArg.status).toBe("quarantined");
    expect(updateArg.last_error_category).toBe("attempt_budget_exhausted_without_result");
    expect(updateArg).not.toHaveProperty("attempts");
    expect(updateArg.quarantined_at).not.toBeNull();
  });
});

describe("revertGmailSyncMessageAttemptBegin", () => {
  it("deletes the row when there was no prior row", async () => {
    const c = makeChain();
    (c.eq as ReturnType<typeof vi.fn>).mockReturnValueOnce(c).mockResolvedValueOnce({ error: null });
    await revertGmailSyncMessageAttemptBegin(c as never, "u1", "m1", null);
    expect(c.delete).toHaveBeenCalled();
  });

  it("restores the row to its exact prior state when one existed", async () => {
    const c = makeChain();
    (c.eq as ReturnType<typeof vi.fn>).mockReturnValueOnce(c).mockResolvedValueOnce({ error: null });
    await revertGmailSyncMessageAttemptBegin(c as never, "u1", "m1", ROW);
    const updateArg = (c.update as ReturnType<typeof vi.fn>).mock.calls[0]![0] as Record<string, unknown>;
    expect(updateArg.attempts).toBe(ROW.attempts);
    expect(updateArg.status).toBe(ROW.status);
    expect(updateArg.gmail_thread_id).toBe(ROW.gmail_thread_id);
    expect(updateArg.sender_domain).toBe(ROW.sender_domain);
  });
});

describe("listQuarantinedGmailSyncMessageAttempts", () => {
  it("filters by status=quarantined, orders by quarantined_at desc, and applies the limit", async () => {
    const c = makeChain();
    (c.limit as ReturnType<typeof vi.fn>).mockResolvedValue({ data: [ROW], error: null });
    const result = await listQuarantinedGmailSyncMessageAttempts(c as never, "u1", 10);
    expect(result).toEqual([ROW]);
    expect(c.eq).toHaveBeenCalledWith("status", "quarantined");
    expect(c.order).toHaveBeenCalledWith("quarantined_at", { ascending: false });
    expect(c.limit).toHaveBeenCalledWith(10);
  });
});

describe("recordGmailSyncMessageRateLimitAbort", () => {
  it("restores attempts to the prior row's value (never spends the processing-attempt budget) and stores the running rate-limit-abort streak", async () => {
    const c = makeChain();
    (c.upsert as ReturnType<typeof vi.fn>).mockResolvedValue({ error: null });
    await recordGmailSyncMessageRateLimitAbort(c as never, "u1", "m1", {
      priorRow: { ...ROW, attempts: 2, consecutive_rate_limit_aborts: 1 },
      consecutiveRateLimitAborts: 2,
      quarantine: false,
      gmailThreadId: "t1",
      senderDomain: "hdfcbank.com",
    });
    const [payload, opts] = (c.upsert as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(payload).toMatchObject({
      user_id: "u1",
      gmail_message_id: "m1",
      attempts: 2,
      status: "failed",
      consecutive_rate_limit_aborts: 2,
      last_error_category: "rate_limited",
      quarantined_at: null,
    });
    expect(opts).toEqual({ onConflict: "user_id,gmail_message_id" });
  });

  it("defaults attempts to 0 and the streak starts at the given count when there is no prior row (message never attempted before)", async () => {
    const c = makeChain();
    (c.upsert as ReturnType<typeof vi.fn>).mockResolvedValue({ error: null });
    await recordGmailSyncMessageRateLimitAbort(c as never, "u1", "m2", {
      priorRow: null,
      consecutiveRateLimitAborts: 1,
      quarantine: false,
      gmailThreadId: null,
      senderDomain: null,
    });
    const payload = (c.upsert as ReturnType<typeof vi.fn>).mock.calls[0]![0] as Record<string, unknown>;
    expect(payload.attempts).toBe(0);
    expect(payload.consecutive_rate_limit_aborts).toBe(1);
  });

  it("sets status=quarantined and a non-null quarantined_at when the caller signals the streak cap is reached", async () => {
    const c = makeChain();
    (c.upsert as ReturnType<typeof vi.fn>).mockResolvedValue({ error: null });
    await recordGmailSyncMessageRateLimitAbort(c as never, "u1", "m1", {
      priorRow: { ...ROW, attempts: 0, consecutive_rate_limit_aborts: 4 },
      consecutiveRateLimitAborts: 5,
      quarantine: true,
      gmailThreadId: "t1",
      senderDomain: "hdfcbank.com",
    });
    const payload = (c.upsert as ReturnType<typeof vi.fn>).mock.calls[0]![0] as Record<string, unknown>;
    expect(payload.status).toBe("quarantined");
    expect(payload.consecutive_rate_limit_aborts).toBe(5);
    expect(payload.quarantined_at).not.toBeNull();
  });

  it("throws on database error", async () => {
    const c = makeChain();
    (c.upsert as ReturnType<typeof vi.fn>).mockResolvedValue({ error: { message: "db error" } });
    await expect(
      recordGmailSyncMessageRateLimitAbort(c as never, "u1", "m1", {
        priorRow: null,
        consecutiveRateLimitAborts: 1,
        quarantine: false,
        gmailThreadId: null,
        senderDomain: null,
      }),
    ).rejects.toMatchObject({ message: "db error" });
  });
});

describe("requeueGmailSyncMessageAttempt", () => {
  it("returns true when a row existed and was deleted", async () => {
    const c = makeChain();
    (c.select as ReturnType<typeof vi.fn>).mockResolvedValue({ data: [{ id: "a1" }], error: null });
    expect(await requeueGmailSyncMessageAttempt(c as never, "u1", "m1")).toBe(true);
  });

  it("returns false when no row existed", async () => {
    const c = makeChain();
    (c.select as ReturnType<typeof vi.fn>).mockResolvedValue({ data: [], error: null });
    expect(await requeueGmailSyncMessageAttempt(c as never, "u1", "m1")).toBe(false);
  });
});
