import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  getGmailConnection,
  upsertGmailConnection,
  getGmailEncryptedToken,
  disconnectGmailConnection,
  purgePendingGmailCandidates,
  acquireGmailSyncLock,
  releaseGmailSyncLock,
  GMAIL_SYNC_LEASE_MS,
} from "./gmailConnectionsRepo.js";

/** Build a Supabase-style chainable mock. Each method returns `this` by default;
 *  terminal methods (maybeSingle / single) must be overridden per test. */
function makeChain(terminal: { data: unknown; error: unknown }) {
  const chain: Record<string, unknown> = {};
  const noop = () => chain;
  chain.from = vi.fn(noop);
  chain.select = vi.fn(noop);
  chain.insert = vi.fn(noop);
  chain.upsert = vi.fn(noop);
  chain.update = vi.fn(noop);
  chain.delete = vi.fn(noop);
  chain.eq = vi.fn(noop);
  chain.is = vi.fn(noop);
  chain.in = vi.fn(noop);
  chain.or = vi.fn(noop);
  chain.neq = vi.fn(noop);
  chain.maybeSingle = vi.fn(async () => terminal);
  chain.single = vi.fn(async () => terminal);
  return chain;
}

beforeEach(() => vi.clearAllMocks());

describe("getGmailConnection", () => {
  it("returns null when no row exists", async () => {
    const c = makeChain({ data: null, error: null });
    expect(await getGmailConnection(c as never, "u1")).toBeNull();
  });

  it("maps row to GmailConnectionStatus with isActive=true when revoked_at is null", async () => {
    const row = {
      id: "gc-1",
      google_email: "test@gmail.com",
      sync_status: "idle",
      connected_at: "2026-12-01T10:00:00Z",
      revoked_at: null,
      last_sync_at: null,
      last_sync_error: null,
    };
    const c = makeChain({ data: row, error: null });
    const result = await getGmailConnection(c as never, "u1");
    expect(result).not.toBeNull();
    expect(result!.googleEmail).toBe("test@gmail.com");
    expect(result!.isActive).toBe(true);
  });

  it("maps row to isActive=false when revoked_at is set", async () => {
    const row = {
      id: "gc-1",
      google_email: "test@gmail.com",
      sync_status: "idle",
      connected_at: "2026-12-01T10:00:00Z",
      revoked_at: "2026-12-15T10:00:00Z",
      last_sync_at: null,
      last_sync_error: null,
    };
    const c = makeChain({ data: row, error: null });
    const result = await getGmailConnection(c as never, "u1");
    expect(result!.isActive).toBe(false);
    expect(result!.revokedAt).toBe("2026-12-15T10:00:00Z");
  });

  it("throws when supabase returns an error", async () => {
    const c = makeChain({ data: null, error: { message: "db error", code: "42P01" } });
    await expect(getGmailConnection(c as never, "u1")).rejects.toMatchObject({ message: "db error" });
  });

  it("never selects encrypted_refresh_token (safe metadata only)", async () => {
    const c = makeChain({ data: null, error: null });
    await getGmailConnection(c as never, "u1");
    const selectArg = (c.select as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as string;
    expect(selectArg).not.toContain("encrypted_refresh_token");
  });
});

describe("upsertGmailConnection", () => {
  it("calls upsert with \\x-prefixed hex token and returns connection status", async () => {
    const row = {
      id: "gc-1",
      google_email: "test@gmail.com",
      sync_status: "idle",
      connected_at: "2026-12-20T10:00:00Z",
      revoked_at: null,
      last_sync_at: null,
      last_sync_error: null,
    };
    const c = makeChain({ data: row, error: null });
    const token = Buffer.from("fake-token-bytes");
    await upsertGmailConnection(c as never, "u1", {
      googleEmail: "test@gmail.com",
      encryptedRefreshToken: token,
      scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
    });
    const upsertArg = (c.upsert as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as Record<string, unknown>;
    expect(typeof upsertArg.encrypted_refresh_token).toBe("string");
    expect((upsertArg.encrypted_refresh_token as string).startsWith("\\x")).toBe(true);
    expect(upsertArg.revoked_at).toBeNull();
    expect(upsertArg.google_email).toBe("test@gmail.com");
  });
});

describe("getGmailEncryptedToken", () => {
  it("returns null when no active connection exists", async () => {
    const c = makeChain({ data: null, error: null });
    expect(await getGmailEncryptedToken(c as never, "u1")).toBeNull();
  });

  it("returns null when encrypted_refresh_token is null", async () => {
    const c = makeChain({ data: { encrypted_refresh_token: null }, error: null });
    expect(await getGmailEncryptedToken(c as never, "u1")).toBeNull();
  });

  it("decodes \\x-prefixed hex string to Buffer", async () => {
    const original = Buffer.from("test-secret");
    const hex = `\\x${original.toString("hex")}`;
    const c = makeChain({ data: { encrypted_refresh_token: hex }, error: null });
    const result = await getGmailEncryptedToken(c as never, "u1");
    expect(result).not.toBeNull();
    expect(result!.toString()).toBe("test-secret");
  });

  it("filters to revoked_at IS NULL (active connection only)", async () => {
    const c = makeChain({ data: null, error: null });
    await getGmailEncryptedToken(c as never, "u1");
    const isCalls = (c.is as ReturnType<typeof vi.fn>).mock.calls;
    expect(isCalls.some(([col, val]) => col === "revoked_at" && val === null)).toBe(true);
  });
});

describe("disconnectGmailConnection", () => {
  it("updates encrypted_refresh_token to null and sets revoked_at", async () => {
    const c = makeChain({ data: null, error: null });
    // The .update().eq().is() chain returns {error: null}
    (c.is as ReturnType<typeof vi.fn>).mockResolvedValue({ error: null });
    await disconnectGmailConnection(c as never, "u1");
    const updateArg = (c.update as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as Record<string, unknown>;
    expect(updateArg.encrypted_refresh_token).toBeNull();
    expect(typeof updateArg.revoked_at).toBe("string");
  });

  it("does not overwrite revoked_at on a row that is already disconnected (double-disconnect guard)", async () => {
    const c = makeChain({ data: null, error: null });
    (c.is as ReturnType<typeof vi.fn>).mockResolvedValue({ error: null });
    await disconnectGmailConnection(c as never, "u1");
    // The IS NULL guard must be on the query so a re-call is a no-op in production.
    // Verify by checking the .is() call received ("revoked_at", null).
    expect((c.is as ReturnType<typeof vi.fn>).mock.calls[0]).toEqual(["revoked_at", null]);
  });
});

describe("acquireGmailSyncLock", () => {
  const OWNER = "11111111-2222-3333-4444-555555555555";

  it("acquires with owner token and lease expiry, allowing takeover only when expired", async () => {
    const c = makeChain({ data: null, error: null });
    (c.select as ReturnType<typeof vi.fn>).mockResolvedValue({ data: [{ id: "gc-1" }], error: null });

    expect(await acquireGmailSyncLock(c as never, "u1", OWNER)).toBe(true);

    const updateArg = (c.update as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as Record<string, unknown>;
    expect(updateArg.sync_status).toBe("syncing");
    expect(updateArg.sync_lock_owner).toBe(OWNER);
    const expires = new Date(updateArg.sync_lock_expires_at as string).getTime();
    expect(expires).toBeGreaterThan(Date.now() + GMAIL_SYNC_LEASE_MS - 60_000);
    // Ownership filter, stale-lease takeover condition and NULL-expiry recovery are applied.
    const eqArgs = (c.eq as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[1]);
    expect(eqArgs).toContain("u1");
    const orArg = (c.or as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as string;
    expect(orArg).toContain("sync_status.neq.syncing");
    expect(orArg).toContain("sync_lock_expires_at.lt.");
    // NULL-expiry recovery: a 'syncing' row with NULL expiry (pre-migration
    // stuck lock) must also be recoverable.
    expect(orArg).toContain("sync_lock_expires_at.is.null");
  });

  it("returns false when another execution holds a fresh (non-expired) lease", async () => {
    // The mock returns no rows — simulates the row NOT matching the OR condition
    // because sync_status='syncing' AND expiry is in the future AND expiry is non-null.
    const c = makeChain({ data: null, error: null });
    (c.select as ReturnType<typeof vi.fn>).mockResolvedValue({ data: [], error: null });
    expect(await acquireGmailSyncLock(c as never, "u1", OWNER)).toBe(false);
  });

  it("succeeds when the row has sync_status=syncing and NULL expiry (stuck pre-migration lock)", async () => {
    // The mock returns a row — simulates the conditional UPDATE matching because
    // sync_lock_expires_at IS NULL is in the OR condition.
    const c = makeChain({ data: null, error: null });
    (c.select as ReturnType<typeof vi.fn>).mockResolvedValue({ data: [{ id: "gc-1" }], error: null });
    expect(await acquireGmailSyncLock(c as never, "u1", OWNER)).toBe(true);
    const orArg = (c.or as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as string;
    expect(orArg).toContain("sync_lock_expires_at.is.null");
  });

  it("concurrent acquisition: only one succeeds (the other sees no matching row)", async () => {
    // Owner A acquires: DB returns a row (success).
    const cA = makeChain({ data: null, error: null });
    (cA.select as ReturnType<typeof vi.fn>).mockResolvedValue({ data: [{ id: "gc-1" }], error: null });
    expect(await acquireGmailSyncLock(cA as never, "u1", "owner-A")).toBe(true);

    // Owner B attempts concurrently: DB returns no row because Owner A's UPDATE
    // already set sync_status='syncing' with a fresh expiry — no OR branch matches.
    const cB = makeChain({ data: null, error: null });
    (cB.select as ReturnType<typeof vi.fn>).mockResolvedValue({ data: [], error: null });
    expect(await acquireGmailSyncLock(cB as never, "u1", "owner-B")).toBe(false);
  });

  it("throws on database error", async () => {
    const c = makeChain({ data: null, error: null });
    (c.select as ReturnType<typeof vi.fn>).mockResolvedValue({ data: null, error: { message: "db error" } });
    await expect(acquireGmailSyncLock(c as never, "u1", OWNER)).rejects.toMatchObject({ message: "db error" });
  });
});

describe("releaseGmailSyncLock", () => {
  const OWNER = "11111111-2222-3333-4444-555555555555";

  it("clears the lease and writes state only for the owning execution", async () => {
    const c = makeChain({ data: null, error: null });
    (c.select as ReturnType<typeof vi.fn>).mockResolvedValue({ data: [{ id: "gc-1" }], error: null });

    const released = await releaseGmailSyncLock(c as never, "u1", OWNER, {
      syncStatus: "success",
      historyId: "12345",
      lastSyncError: null,
    });

    expect(released).toBe(true);
    const updateArg = (c.update as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as Record<string, unknown>;
    expect(updateArg.sync_lock_owner).toBeNull();
    expect(updateArg.sync_lock_expires_at).toBeNull();
    expect(updateArg.history_id).toBe("12345");
    expect(updateArg.sync_status).toBe("success");
    // Owner check is part of the WHERE clause.
    const eqArgs = (c.eq as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[1]);
    expect(eqArgs).toContain(OWNER);
  });

  it("returns false when ownership was lost (no row matches)", async () => {
    const c = makeChain({ data: null, error: null });
    (c.select as ReturnType<typeof vi.fn>).mockResolvedValue({ data: [], error: null });
    expect(
      await releaseGmailSyncLock(c as never, "u1", OWNER, { syncStatus: "error" }),
    ).toBe(false);
  });

  it("does not write history_id when it is not supplied", async () => {
    const c = makeChain({ data: null, error: null });
    (c.select as ReturnType<typeof vi.fn>).mockResolvedValue({ data: [{ id: "gc-1" }], error: null });
    await releaseGmailSyncLock(c as never, "u1", OWNER, { syncStatus: "error" });
    const updateArg = (c.update as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as Record<string, unknown>;
    expect("history_id" in updateArg).toBe(false);
  });
});

describe("purgePendingGmailCandidates", () => {
  it("deletes only pending candidates, scoped to user_id, and returns count", async () => {
    const c = makeChain({ data: null, error: null });
    (c.eq as ReturnType<typeof vi.fn>).mockReturnValue(c);
    // The terminal .select() on the delete chain
    (c.select as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: [{ id: "c1" }, { id: "c2" }],
      error: null,
    });
    const count = await purgePendingGmailCandidates(c as never, "u1");
    expect(count).toBe(2);
    // Verify both ownership (user_id) and status (pending) filters are applied.
    const eqArgs = (c.eq as ReturnType<typeof vi.fn>).mock.calls.map(call => call[1]);
    expect(eqArgs).toContain("u1");
    expect(eqArgs).toContain("pending");
  });

  it("returns 0 when no pending candidates exist", async () => {
    const c = makeChain({ data: null, error: null });
    (c.eq as ReturnType<typeof vi.fn>).mockReturnValue(c);
    (c.select as ReturnType<typeof vi.fn>).mockResolvedValue({ data: [], error: null });
    expect(await purgePendingGmailCandidates(c as never, "u1")).toBe(0);
  });
});
