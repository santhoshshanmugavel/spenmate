import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  refreshGmailAccessToken,
  getGmailProfile,
  listGmailMessages,
  getGmailMessageMetadata,
  getGmailMessageText,
  listGmailHistory,
  GmailAuthError,
  GmailHistoryExpiredError,
  GmailRateLimitError,
  GmailApiError,
} from "./gmailApiClient.js";

// Mock global fetch — no production Gmail accounts are accessed.
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function mockResponse(status: number, body: unknown, headers?: Record<string, string>): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  } as unknown as Response;
}

// ---------------------------------------------------------------------------
// Token refresh
// ---------------------------------------------------------------------------

describe("refreshGmailAccessToken", () => {
  it("returns access token on 200", async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse(200, { access_token: "tok_abc", expires_in: 3600 }),
    );
    const result = await refreshGmailAccessToken("refresh_token", "client_id", "client_secret");
    expect(result.accessToken).toBe("tok_abc");
    expect(result.expiresInSeconds).toBe(3600);
  });

  it("throws GmailAuthError on invalid_grant", async () => {
    fetchMock.mockResolvedValueOnce(mockResponse(400, { error: "invalid_grant" }));
    await expect(
      refreshGmailAccessToken("bad_token", "client_id", "client_secret"),
    ).rejects.toThrow(GmailAuthError);
  });

  it("throws GmailAuthError on invalid_client", async () => {
    fetchMock.mockResolvedValueOnce(mockResponse(400, { error: "invalid_client" }));
    await expect(
      refreshGmailAccessToken("tok", "bad_id", "bad_secret"),
    ).rejects.toThrow(GmailAuthError);
  });

  it("throws GmailApiError on unexpected non-200", async () => {
    fetchMock.mockResolvedValueOnce(mockResponse(503, { error: "service_unavailable" }));
    await expect(
      refreshGmailAccessToken("tok", "id", "secret"),
    ).rejects.toThrow(GmailApiError);
  });

  it("throws GmailApiError when response body missing access_token", async () => {
    fetchMock.mockResolvedValueOnce(mockResponse(200, { expires_in: 3600 }));
    await expect(
      refreshGmailAccessToken("tok", "id", "secret"),
    ).rejects.toThrow(GmailApiError);
  });

  it("does not log the refresh token or access token", async () => {
    const consoleSpy = vi.spyOn(console, "error");
    fetchMock.mockResolvedValueOnce(mockResponse(200, { access_token: "SECRET_TOKEN", expires_in: 3600 }));
    await refreshGmailAccessToken("SECRET_REFRESH", "id", "secret");
    for (const call of consoleSpy.mock.calls) {
      const str = JSON.stringify(call);
      expect(str).not.toContain("SECRET_TOKEN");
      expect(str).not.toContain("SECRET_REFRESH");
    }
    consoleSpy.mockRestore();
  });
});

// ---------------------------------------------------------------------------
// Gmail profile
// ---------------------------------------------------------------------------

describe("getGmailProfile", () => {
  it("returns historyId and messagesTotal", async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse(200, { historyId: "12345", messagesTotal: 500 }),
    );
    const profile = await getGmailProfile("access_token");
    expect(profile.historyId).toBe("12345");
    expect(profile.messagesTotal).toBe(500);
  });

  it("throws GmailAuthError on 401", async () => {
    fetchMock.mockResolvedValueOnce(mockResponse(401, { error: "unauthorized" }));
    await expect(getGmailProfile("bad_token")).rejects.toThrow(GmailAuthError);
  });

  it("throws GmailRateLimitError on 429 with Retry-After", async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse(429, {}, { "Retry-After": "30" }),
    );
    const err = await getGmailProfile("tok").catch((e) => e);
    expect(err).toBeInstanceOf(GmailRateLimitError);
    expect((err as GmailRateLimitError).retryAfterSeconds).toBe(30);
  });
});

// ---------------------------------------------------------------------------
// Message list
// ---------------------------------------------------------------------------

describe("listGmailMessages", () => {
  it("returns message refs and nextPageToken", async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse(200, {
        messages: [
          { id: "msg1", threadId: "thread1" },
          { id: "msg2", threadId: "thread2" },
        ],
        nextPageToken: "page2",
        resultSizeEstimate: 100,
      }),
    );
    const result = await listGmailMessages("access_token", { maxResults: 10, q: "in:inbox" });
    expect(result.messages).toHaveLength(2);
    expect(result.messages[0]).toEqual({ id: "msg1", threadId: "thread1" });
    expect(result.nextPageToken).toBe("page2");
    expect(result.resultSizeEstimate).toBe(100);
  });

  it("returns empty array when no messages field", async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse(200, { resultSizeEstimate: 0 }),
    );
    const result = await listGmailMessages("access_token", {});
    expect(result.messages).toHaveLength(0);
    expect(result.nextPageToken).toBeNull();
  });

  it("caps maxResults at 500", async () => {
    fetchMock.mockResolvedValueOnce(mockResponse(200, { messages: [] }));
    await listGmailMessages("access_token", { maxResults: 9999 });
    const url = (fetchMock.mock.calls[0]![0] as string);
    expect(url).toContain("maxResults=500");
  });

  it("includes q parameter when provided", async () => {
    fetchMock.mockResolvedValueOnce(mockResponse(200, { messages: [] }));
    await listGmailMessages("access_token", { q: "from:bank@example.com" });
    const url = (fetchMock.mock.calls[0]![0] as string);
    expect(url).toContain("q=");
    expect(decodeURIComponent(url)).toContain("from:bank@example.com");
  });

  it("throws GmailAuthError on 401", async () => {
    fetchMock.mockResolvedValueOnce(mockResponse(401, {}));
    await expect(listGmailMessages("bad_token", {})).rejects.toThrow(GmailAuthError);
  });

  it("throws GmailRateLimitError on 429", async () => {
    fetchMock.mockResolvedValueOnce(mockResponse(429, {}, { "Retry-After": "60" }));
    await expect(listGmailMessages("token", {})).rejects.toThrow(GmailRateLimitError);
  });
});

// ---------------------------------------------------------------------------
// Message metadata (format=metadata, no body)
// ---------------------------------------------------------------------------

describe("getGmailMessageMetadata", () => {
  it("returns headers without full message body", async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse(200, {
        id: "msg1",
        threadId: "thread1",
        historyId: "55555",
        internalDate: "1735000000000",
        payload: {
          headers: [
            { name: "From", value: "bank@example.com" },
            { name: "Subject", value: "Transaction Alert" },
            { name: "Date", value: "Thu, 20 Dec 2026 10:00:00 +0000" },
          ],
        },
      }),
    );
    const meta = await getGmailMessageMetadata("access_token", "msg1");
    expect(meta.id).toBe("msg1");
    expect(meta.headers["From"]).toBe("bank@example.com");
    expect(meta.headers["Subject"]).toBe("Transaction Alert");
    expect(meta.historyId).toBe("55555");
  });

  it("requests format=metadata in URL", async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse(200, { id: "msg1", threadId: "t1", historyId: "1", internalDate: "0", payload: { headers: [] } }),
    );
    await getGmailMessageMetadata("access_token", "msg1");
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).toContain("format=metadata");
  });

  it("throws GmailAuthError on 401 (revoked credentials)", async () => {
    fetchMock.mockResolvedValueOnce(mockResponse(401, {}));
    await expect(getGmailMessageMetadata("bad", "msg1")).rejects.toThrow(GmailAuthError);
  });

  it("classifies a 404 (message not found) as GmailApiError, not an auth error", async () => {
    fetchMock.mockResolvedValueOnce(mockResponse(404, {}));
    const err = await getGmailMessageMetadata("token", "gone").catch((e) => e);
    expect(err).toBeInstanceOf(GmailApiError);
    expect(err).not.toBeInstanceOf(GmailAuthError);
    expect((err as GmailApiError).status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// Failure classification
// ---------------------------------------------------------------------------

describe("failure classification", () => {
  it("classifies 403 as a non-retryable authorization error", async () => {
    fetchMock.mockResolvedValueOnce(mockResponse(403, {}));
    const err = await getGmailProfile("token").catch((e) => e);
    expect(err).toBeInstanceOf(GmailApiError);
    expect((err as GmailApiError).status).toBe(403);
    expect((err as GmailApiError).retryable).toBe(false);
    expect((err as GmailApiError).message).toMatch(/insufficient authorization/i);
  });

  it("classifies 5xx as a retryable API error", async () => {
    fetchMock.mockResolvedValueOnce(mockResponse(503, {}));
    const err = await getGmailProfile("token").catch((e) => e);
    expect(err).toBeInstanceOf(GmailApiError);
    expect((err as GmailApiError).retryable).toBe(true);
  });

  it("classifies a network failure as a retryable API error without leaking the URL", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    const err = await getGmailProfile("token").catch((e) => e);
    expect(err).toBeInstanceOf(GmailApiError);
    expect((err as GmailApiError).retryable).toBe(true);
    expect((err as GmailApiError).message).not.toMatch(/https?:\/\//);
  });
});

// ---------------------------------------------------------------------------
// History (incremental sync)
// ---------------------------------------------------------------------------

describe("listGmailHistory", () => {
  it("returns history records and updated historyId", async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse(200, {
        history: [
          { id: "h1", messages: [{ id: "msg3", threadId: "t3" }] },
          { id: "h2", messages: [{ id: "msg4", threadId: "t4" }] },
        ],
        historyId: "99999",
        nextPageToken: null,
      }),
    );
    const result = await listGmailHistory("access_token", "55555");
    expect(result.history).toHaveLength(2);
    expect(result.historyId).toBe("99999");
    expect(result.nextPageToken).toBeNull();
  });

  it("throws GmailHistoryExpiredError on 404 (historyId too old) — NOT an auth error", async () => {
    fetchMock.mockResolvedValueOnce(mockResponse(404, { error: "not_found" }));
    const err = await listGmailHistory("token", "old_id").catch((e) => e);
    expect(err).toBeInstanceOf(GmailHistoryExpiredError);
    expect(err).not.toBeInstanceOf(GmailAuthError);
  });

  it("throws GmailAuthError on 401 (credentials really invalid)", async () => {
    fetchMock.mockResolvedValueOnce(mockResponse(401, { error: "unauthorized" }));
    await expect(listGmailHistory("token", "123")).rejects.toThrow(GmailAuthError);
  });

  it("includes startHistoryId and historyTypes in URL", async () => {
    fetchMock.mockResolvedValueOnce(mockResponse(200, { history: [], historyId: "1" }));
    await listGmailHistory("token", "12345");
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).toContain("startHistoryId=12345");
    expect(url).toContain("historyTypes=messageAdded");
  });

  it("includes pageToken when provided", async () => {
    fetchMock.mockResolvedValueOnce(mockResponse(200, { history: [], historyId: "1" }));
    await listGmailHistory("token", "12345", 50, "next_page");
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).toContain("pageToken=next_page");
  });
});

// ---------------------------------------------------------------------------
// Authorization header security
// ---------------------------------------------------------------------------
// Message body text (format=full, no attachments)
// ---------------------------------------------------------------------------

function base64url(text: string): string {
  return Buffer.from(text).toString("base64url");
}

function makeMimePayload(mimeType: string, text: string) {
  return { mimeType, body: { data: base64url(text), size: text.length } };
}

describe("getGmailMessageText", () => {
  it("decodes text/plain body", async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse(200, {
        payload: makeMimePayload("text/plain", "Hello world"),
      }),
    );
    const text = await getGmailMessageText("tok", "msg1");
    expect(text).toContain("Hello world");
  });

  it("falls back to text/html when no text/plain part exists", async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse(200, {
        payload: makeMimePayload("text/html", "<p>Hello</p>"),
      }),
    );
    const text = await getGmailMessageText("tok", "msg2");
    expect(text).toContain("<p>Hello</p>");
  });

  it("returns empty string when payload is missing", async () => {
    fetchMock.mockResolvedValueOnce(mockResponse(200, {}));
    const text = await getGmailMessageText("tok", "msg3");
    expect(text).toBe("");
  });

  it("skips attachment parts (attachmentId present)", async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse(200, {
        payload: {
          mimeType: "multipart/mixed",
          parts: [
            makeMimePayload("text/plain", "Body text"),
            // Attachment part — should be skipped
            {
              mimeType: "application/pdf",
              filename: "statement.pdf",
              body: { attachmentId: "att-123", size: 1000 },
            },
          ],
        },
      }),
    );
    const text = await getGmailMessageText("tok", "msg4");
    expect(text).toContain("Body text");
    expect(text).not.toContain("att-123");
  });

  it("skips inline attachments (filename present)", async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse(200, {
        payload: {
          mimeType: "multipart/related",
          parts: [
            makeMimePayload("text/plain", "Main content"),
            {
              mimeType: "image/png",
              filename: "logo.png",
              body: { data: base64url("png-bytes"), size: 8 },
            },
          ],
        },
      }),
    );
    const text = await getGmailMessageText("tok", "msg5");
    expect(text).toContain("Main content");
    expect(text).not.toContain("png-bytes");
  });

  it("uses format=full query parameter", async () => {
    fetchMock.mockResolvedValueOnce(mockResponse(200, {}));
    await getGmailMessageText("tok", "msg6");
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).toContain("format=full");
    expect(url).not.toContain("format=metadata");
  });

  it("throws GmailAuthError on 401", async () => {
    fetchMock.mockResolvedValueOnce(mockResponse(401, {}));
    await expect(getGmailMessageText("tok", "msg7")).rejects.toBeInstanceOf(GmailAuthError);
  });
});

// ---------------------------------------------------------------------------

describe("authorization header security", () => {
  it("sends Bearer token in Authorization header", async () => {
    fetchMock.mockResolvedValueOnce(mockResponse(200, { historyId: "1", messagesTotal: 0 }));
    await getGmailProfile("my_access_token");
    const headers = fetchMock.mock.calls[0]![1]?.headers as Record<string, string> | undefined;
    expect(headers?.["Authorization"]).toBe("Bearer my_access_token");
  });

  it("does not log the access token on 401", async () => {
    fetchMock.mockResolvedValueOnce(mockResponse(401, {}));
    const consoleSpy = vi.spyOn(console, "error");
    await getGmailProfile("SECRET_TOKEN").catch(() => {});
    for (const call of consoleSpy.mock.calls) {
      expect(JSON.stringify(call)).not.toContain("SECRET_TOKEN");
    }
    consoleSpy.mockRestore();
  });
});
