import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import type { AuthContext } from "../types.js";
import type { TypedSupabaseClient } from "@spencare/domain-infra";

// ── mock domain-infra before importing the module under test ──────────────────
vi.mock("@spencare/domain-infra", () => ({
  encryptSecret: vi.fn((text: string) => Buffer.from(`enc:${text}`)),
  decryptSecret: vi.fn((buf: Buffer) => buf.toString().replace(/^enc:/, "")),
  upsertGmailConnection: vi.fn(),
  getGmailEncryptedToken: vi.fn(),
  disconnectGmailConnection: vi.fn(),
  purgePendingGmailCandidates: vi.fn(),
}));

import {
  connectGmail,
  disconnectGmail,
  hasGmailReadonlyScope,
  parseGrantedGmailScopes,
} from "./gmailConnection.js";
import {
  encryptSecret,
  decryptSecret,
  upsertGmailConnection,
  getGmailEncryptedToken,
  disconnectGmailConnection,
  purgePendingGmailCandidates,
} from "@spencare/domain-infra";

const TEST_KEY = "a".repeat(64);

function makeCtx(): AuthContext {
  return {
    userId: "user-1",
    email: "user@example.com",
    supabase: {} as TypedSupabaseClient,
    serviceRoleSupabase: {} as TypedSupabaseClient,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.GMAIL_TOKEN_ENCRYPTION_KEY = TEST_KEY;
});

afterEach(() => {
  delete process.env.GMAIL_TOKEN_ENCRYPTION_KEY;
});

describe("connectGmail", () => {
  it("encrypts the refresh token and calls upsertGmailConnection", async () => {
    const connectionStatus = {
      id: "gc-1",
      googleEmail: "test@gmail.com",
      syncStatus: "idle" as const,
      connectedAt: "2026-12-20T10:00:00Z",
      revokedAt: null,
      lastSyncAt: null,
      lastSyncError: null,
      isActive: true,
    };
    vi.mocked(upsertGmailConnection).mockResolvedValue(connectionStatus);

    const grantedScopes = [
      "https://www.googleapis.com/auth/gmail.readonly",
      "openid",
      "email",
    ];
    const result = await connectGmail(makeCtx(), {
      googleEmail: "test@gmail.com",
      refreshToken: "ya29.real-refresh-token",
      grantedScopes,
    });

    expect(encryptSecret).toHaveBeenCalledWith("ya29.real-refresh-token", TEST_KEY);
    expect(upsertGmailConnection).toHaveBeenCalledWith(
      expect.anything(),
      "user-1",
      expect.objectContaining({ googleEmail: "test@gmail.com", scopes: grantedScopes }),
    );
    expect(result.connection).toEqual(connectionStatus);
  });

  it("throws when GMAIL_TOKEN_ENCRYPTION_KEY is missing", async () => {
    delete process.env.GMAIL_TOKEN_ENCRYPTION_KEY;
    await expect(
      connectGmail(makeCtx(), {
        googleEmail: "x@g.com",
        refreshToken: "tok",
        grantedScopes: ["https://www.googleapis.com/auth/gmail.readonly"],
      }),
    ).rejects.toThrow("GMAIL_TOKEN_ENCRYPTION_KEY");
  });

  it("refuses to store a connection when gmail.readonly was not granted", async () => {
    await expect(
      connectGmail(makeCtx(), {
        googleEmail: "x@g.com",
        refreshToken: "tok",
        grantedScopes: ["openid", "email"],
      }),
    ).rejects.toThrow("Gmail read-only scope was not granted.");
    expect(upsertGmailConnection).not.toHaveBeenCalled();
  });
});

describe("granted Gmail scopes", () => {
  it("splits Google's space-delimited scope string", () => {
    expect(parseGrantedGmailScopes("openid email https://www.googleapis.com/auth/gmail.readonly")).toEqual([
      "openid",
      "email",
      "https://www.googleapis.com/auth/gmail.readonly",
    ]);
  });

  it("detects gmail.readonly only when actually granted", () => {
    expect(hasGmailReadonlyScope("openid https://www.googleapis.com/auth/gmail.readonly")).toBe(true);
    expect(hasGmailReadonlyScope("openid email")).toBe(false);
    expect(hasGmailReadonlyScope(null)).toBe(false);
  });
});

describe("disconnectGmail", () => {
  it("retrieves token, calls Google revocation, then disconnects locally", async () => {
    const encToken = Buffer.from("enc:ya29.token");
    vi.mocked(getGmailEncryptedToken).mockResolvedValue(encToken);
    vi.mocked(decryptSecret).mockReturnValue("ya29.token");
    vi.mocked(disconnectGmailConnection).mockResolvedValue(undefined);
    vi.mocked(purgePendingGmailCandidates).mockResolvedValue(3);

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(null, { status: 200 }),
    );

    const result = await disconnectGmail(makeCtx());

    expect(fetchSpy).toHaveBeenCalledWith(
      "https://oauth2.googleapis.com/revoke",
      expect.objectContaining({ method: "POST" }),
    );
    expect(disconnectGmailConnection).toHaveBeenCalledWith(expect.anything(), "user-1");
    expect(result.googleRevocationSucceeded).toBe(true);
    expect(result.candidatesPurged).toBe(3);

    fetchSpy.mockRestore();
  });

  it("still disconnects locally when Google revocation returns non-200", async () => {
    vi.mocked(getGmailEncryptedToken).mockResolvedValue(Buffer.from("enc:token"));
    vi.mocked(decryptSecret).mockReturnValue("token");
    vi.mocked(disconnectGmailConnection).mockResolvedValue(undefined);
    vi.mocked(purgePendingGmailCandidates).mockResolvedValue(0);

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "server_error" }), { status: 500 }),
    );

    const result = await disconnectGmail(makeCtx());

    expect(disconnectGmailConnection).toHaveBeenCalled();
    expect(result.googleRevocationSucceeded).toBe(false);

    fetchSpy.mockRestore();
  });

  it("still disconnects locally when Google revocation throws a network error", async () => {
    vi.mocked(getGmailEncryptedToken).mockResolvedValue(Buffer.from("enc:token"));
    vi.mocked(decryptSecret).mockReturnValue("token");
    vi.mocked(disconnectGmailConnection).mockResolvedValue(undefined);
    vi.mocked(purgePendingGmailCandidates).mockResolvedValue(0);

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Network error"));

    const result = await disconnectGmail(makeCtx());

    expect(disconnectGmailConnection).toHaveBeenCalled();
    expect(result.googleRevocationSucceeded).toBe(false);

    fetchSpy.mockRestore();
  });

  it("treats already-revoked token (400 token_revoked) as successful Google revocation", async () => {
    vi.mocked(getGmailEncryptedToken).mockResolvedValue(Buffer.from("enc:token"));
    vi.mocked(decryptSecret).mockReturnValue("token");
    vi.mocked(disconnectGmailConnection).mockResolvedValue(undefined);
    vi.mocked(purgePendingGmailCandidates).mockResolvedValue(0);

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "token_revoked" }), { status: 400 }),
    );

    const result = await disconnectGmail(makeCtx());
    expect(result.googleRevocationSucceeded).toBe(true);

    fetchSpy.mockRestore();
  });

  it("treats invalid_token (400 invalid_token) as successful Google revocation", async () => {
    vi.mocked(getGmailEncryptedToken).mockResolvedValue(Buffer.from("enc:token"));
    vi.mocked(decryptSecret).mockReturnValue("token");
    vi.mocked(disconnectGmailConnection).mockResolvedValue(undefined);
    vi.mocked(purgePendingGmailCandidates).mockResolvedValue(0);

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "invalid_token" }), { status: 400 }),
    );

    const result = await disconnectGmail(makeCtx());
    expect(result.googleRevocationSucceeded).toBe(true);

    fetchSpy.mockRestore();
  });

  it("still disconnects locally when no credential is stored (idempotent)", async () => {
    vi.mocked(getGmailEncryptedToken).mockResolvedValue(null);
    vi.mocked(disconnectGmailConnection).mockResolvedValue(undefined);
    vi.mocked(purgePendingGmailCandidates).mockResolvedValue(0);

    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const result = await disconnectGmail(makeCtx());

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(disconnectGmailConnection).toHaveBeenCalled();
    expect(result.googleRevocationSucceeded).toBe(false);

    fetchSpy.mockRestore();
  });

  it("still disconnects locally when decryption fails", async () => {
    vi.mocked(getGmailEncryptedToken).mockResolvedValue(Buffer.from("bad-ciphertext"));
    vi.mocked(decryptSecret).mockImplementation(() => {
      throw new Error("Decryption authentication tag mismatch");
    });
    vi.mocked(disconnectGmailConnection).mockResolvedValue(undefined);
    vi.mocked(purgePendingGmailCandidates).mockResolvedValue(0);

    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const result = await disconnectGmail(makeCtx());

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(disconnectGmailConnection).toHaveBeenCalled();
    expect(result.googleRevocationSucceeded).toBe(false);

    fetchSpy.mockRestore();
  });

  it("throws when GMAIL_TOKEN_ENCRYPTION_KEY is missing", async () => {
    delete process.env.GMAIL_TOKEN_ENCRYPTION_KEY;
    await expect(disconnectGmail(makeCtx())).rejects.toThrow("GMAIL_TOKEN_ENCRYPTION_KEY");
  });
});
