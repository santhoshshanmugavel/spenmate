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
  MAX_BODY_CHARS,
} from "./gmailApiClient.js";
import { extractFinancialEmail } from "@spencare/domain-core";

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
    const { text, truncated } = await getGmailMessageText("tok", "msg1");
    expect(text).toContain("Hello world");
    expect(truncated).toBe(false);
  });

  it("falls back to text/html when no text/plain part exists, converted to visible text", async () => {
    // Previously this asserted the raw, UN-stripped markup ("<p>Hello</p>")
    // was returned verbatim — that was the bug reported by AppSec (the
    // doc comment on getGmailMessageText already claimed HTML was
    // "stripped to raw characters", but the code never did this). The
    // expectation below reflects the fixed, intended behavior.
    fetchMock.mockResolvedValueOnce(
      mockResponse(200, {
        payload: makeMimePayload("text/html", "<p>Hello</p>"),
      }),
    );
    const { text } = await getGmailMessageText("tok", "msg2");
    expect(text).toContain("Hello");
    expect(text).not.toContain("<p>");
    expect(text).not.toContain("</p>");
  });

  it("returns empty text and truncated:false when payload is missing", async () => {
    fetchMock.mockResolvedValueOnce(mockResponse(200, {}));
    const result = await getGmailMessageText("tok", "msg3");
    expect(result).toEqual({ text: "", truncated: false });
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
    const { text } = await getGmailMessageText("tok", "msg4");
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
    const { text } = await getGmailMessageText("tok", "msg5");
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

  it("reports truncated:true, computed from the pre-slice length, when the joined text exceeds MAX_BODY_CHARS", async () => {
    // Prompt 7 fix: this is the signal body_truncated depends on downstream.
    // text.length alone can never reveal this (it is always <= MAX_BODY_CHARS,
    // truncated or not) — truncated must be computed BEFORE the slice.
    const oversized = "x".repeat(MAX_BODY_CHARS + 500);
    fetchMock.mockResolvedValueOnce(mockResponse(200, { payload: makeMimePayload("text/plain", oversized) }));
    const { text, truncated } = await getGmailMessageText("tok", "msg-truncated-signal");
    expect(text.length).toBe(MAX_BODY_CHARS);
    expect(truncated).toBe(true);
  });

  it("reports truncated:false when the joined text is exactly at MAX_BODY_CHARS (boundary, not exceeding it)", async () => {
    const exact = "x".repeat(MAX_BODY_CHARS);
    fetchMock.mockResolvedValueOnce(mockResponse(200, { payload: makeMimePayload("text/plain", exact) }));
    const { text, truncated } = await getGmailMessageText("tok", "msg-exact-boundary");
    expect(text.length).toBe(MAX_BODY_CHARS);
    expect(truncated).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Phase 2 residual-risk verification (Prompt 7): MIME parts are
// CONCATENATED (collectTextParts pushes one string per part, then
// getGmailMessageText does `parts.join("\n").slice(0, MAX_BODY_CHARS)`),
// not processed/capped independently. This is the literal scenario a
// prior reviewer raised as a blocking concern: if real transaction
// evidence lives in a MIME part that is concatenated AFTER enough
// preceding content, the MAX_BODY_CHARS cap can cut it off entirely, even
// though that part on its own would have fit comfortably.
//
// Prompt 7 ALSO fixed a second, separate bug this block originally
// demonstrated as a GAP: `body_truncated` never fired for a real Gmail
// message through this pipeline, because getGmailMessageText's own cap
// already reduced `text` to <= MAX_BODY_LENGTH before parse.ts's own
// `body.length > MAX_BODY_LENGTH` check could ever see the overflow.
// getGmailMessageText now returns `{ text, truncated }` (truncated computed
// from the PRE-slice length), and callers thread `truncated` through as
// GmailMessageEvidence.bodyTruncated — every test below that goes through
// the real getGmailMessageText now does the same, and asserts the warning
// (and the "Email truncated" badge, in apps/web's gmail-review.test.tsx)
// correctly fires.
// ---------------------------------------------------------------------------

describe("getGmailMessageText — MIME parts are concatenated BEFORE the cap applies", () => {
  it("drops real transaction evidence in a later text/plain part entirely when an earlier sibling part alone exceeds the cap, and now correctly flags body_truncated", async () => {
    const sentence = "Please see our terms and conditions for this notice. ";
    const boilerplateOnly = sentence.repeat(Math.ceil((MAX_BODY_CHARS + 500) / sentence.length));
    expect(boilerplateOnly.length).toBeGreaterThan(MAX_BODY_CHARS);
    const realEvidence =
      "Rs.500.00 debited from account ending 1234 via UPI on 01 Dec 2026. UPI transaction reference: 998877665544.";

    fetchMock.mockResolvedValueOnce(
      mockResponse(200, {
        payload: {
          mimeType: "multipart/mixed",
          parts: [makeMimePayload("text/plain", boilerplateOnly), makeMimePayload("text/plain", realEvidence)],
        },
      }),
    );

    const { text, truncated } = await getGmailMessageText("tok", "msg-concat-drop");

    expect(text.length).toBe(MAX_BODY_CHARS);
    expect(truncated).toBe(true);
    // The real part never contributed anything: it was fully past the cap
    // once concatenated after the boilerplate part.
    expect(text).not.toContain("Rs.500.00");
    expect(text).not.toContain("998877665544");

    // Confirm the consequence end-to-end: with zero surviving transaction
    // evidence, extraction correctly reports `missing`, never a
    // fabricated amount — AND, now that the real caller threads the
    // upstream truncated signal, the reviewer is honestly warned.
    const r = extractFinancialEmail({
      messageId: "msg-concat-drop",
      senderAddress: "alerts@example-bank.test",
      subject: "Account notice",
      receivedAt: "2026-12-20T10:00:00+05:30",
      bodyText: text,
      bodyTruncated: truncated,
    });
    expect(r.amount.kind).not.toBe("present");
    expect(r.warnings).toContain("body_truncated");
  });

  it("FIXED (previously a GAP): body_truncated now correctly fires for a real oversized message through the actual production pipeline, because getGmailMessageText's truncated signal is threaded through instead of re-derived from text.length downstream", async () => {
    // This is the exact real-pipeline sequence: gmailSync.ts's
    // runExtractionPass calls getGmailMessageText(...), destructures
    // { text, truncated }, and passes BOTH into
    // processGmailMessageForCandidates's evidence (bodyText, bodyTruncated).
    const oversizedSinglePart = "Rs.733.00 debited via UPI on 01 Jan 2026. ".repeat(2000);
    expect(oversizedSinglePart.length).toBeGreaterThan(MAX_BODY_CHARS);

    fetchMock.mockResolvedValueOnce(
      mockResponse(200, { payload: makeMimePayload("text/plain", oversizedSinglePart) }),
    );
    const { text, truncated } = await getGmailMessageText("tok", "msg-real-pipeline-oversized");

    // getGmailMessageText's own cap already fired (real content was lost:
    // the fetched part was longer than what is returned), and it reports
    // that honestly via `truncated` — computed from the PRE-slice length,
    // not re-derived from text.length (which can never exceed the cap).
    expect(text.length).toBe(MAX_BODY_CHARS);
    expect(text.length).toBeLessThan(oversizedSinglePart.length);
    expect(truncated).toBe(true);

    const r = extractFinancialEmail({
      messageId: "msg-real-pipeline-oversized",
      senderAddress: "alerts@example-bank.test",
      subject: "Debit alert",
      receivedAt: "2026-01-01T10:00:00+05:30",
      bodyText: text, // exactly what runExtractionPass actually passes through
      bodyTruncated: truncated, // ...and now also threads this, the actual fix
    });

    // The message WAS truncated (real content was discarded upstream), and
    // normalizeEmailEvidence now honors the real upstream signal (ORed
    // with its own length check) instead of re-deriving it incorrectly
    // from an already-capped string. This is what makes the "Email
    // truncated" badge and the plain-language explanation reachable for
    // every real Gmail sync message, not only the synthetic test fixture
    // that bypasses getGmailMessageText entirely.
    expect(r.warnings).toContain("body_truncated");
  });

  it("partially drops real transaction evidence when the cap falls in the middle of the later part, rather than cutting at a part boundary", async () => {
    // Boundary lands inside realEvidence: only its first N characters
    // ("Rs.500.00") survive, with the "debited from..." context that
    // would have given it transaction-role evidence cut away.
    const survivingPrefix = "Rs.500.00";
    const realEvidence = "Rs.500.00 debited from account ending 1234 via UPI on 01 Dec 2026.";
    // parts.join("\n") inserts one "\n" between the boilerplate and
    // realEvidence; the cap must land exactly survivingPrefix.length chars
    // into realEvidence.
    const boilerplate = "B".repeat(MAX_BODY_CHARS - 1 - survivingPrefix.length);

    fetchMock.mockResolvedValueOnce(
      mockResponse(200, {
        payload: {
          mimeType: "multipart/mixed",
          parts: [makeMimePayload("text/plain", boilerplate), makeMimePayload("text/plain", realEvidence)],
        },
      }),
    );

    const { text, truncated } = await getGmailMessageText("tok", "msg-concat-partial");

    expect(text.length).toBe(MAX_BODY_CHARS);
    expect(truncated).toBe(true);
    expect(text.endsWith(survivingPrefix)).toBe(true);
    expect(text).not.toContain("debited");
  });

  it("END-TO-END (real MIME parts, no direct-call shortcut): the MIME-concatenation cap can strip a transaction's own date while leaving an unrelated date as the only survivor, through the actual getGmailMessageText pipeline — and the reviewer is now correctly warned", async () => {
    // Same mis-pairing shape as
    // gmailEmail/truncation-pairing.test.ts's adversarial test, but built
    // from real MIME parts through the real infra-layer cap instead of a
    // direct extractFinancialEmail call — this is what the production
    // gmailSync.ts -> getGmailMessageText -> processGmailMessageForCandidates
    // path actually sees. The mis-pairing itself (an amount paired with an
    // unrelated date) is an inherent, scope-acknowledged limitation of
    // heuristic extraction under truncation — not fixed here; every
    // resulting row is still only ever an unconfirmed candidate requiring
    // human review (see gmailCandidates.test.ts). What Prompt 7 fixes is
    // that the reviewer is now honestly told the body was truncated.
    const unrelatedDateSentence = "Your last successful login was recorded on 01 Jan 2026.";
    const chargeIntro = "A new charge of Rs.733.00 was debited from your account via UPI on ";
    const chargeTail = "15 Mar 2026 for Coffee Shop purchase. Thank you for banking with us.";

    // parts.join("\n") inserts one "\n" between each part.
    const joinSeparators = 1;
    const fillerLen = MAX_BODY_CHARS - (unrelatedDateSentence.length + joinSeparators + chargeIntro.length);
    expect(fillerLen).toBeGreaterThan(0);
    const filler = "F".repeat(fillerLen);

    fetchMock.mockResolvedValueOnce(
      mockResponse(200, {
        payload: {
          mimeType: "multipart/mixed",
          parts: [
            makeMimePayload("text/plain", unrelatedDateSentence),
            makeMimePayload("text/plain", `${filler}\n${chargeIntro}${chargeTail}`),
          ],
        },
      }),
    );

    const { text, truncated } = await getGmailMessageText("tok", "msg-real-mime-pairing");
    expect(text.length).toBe(MAX_BODY_CHARS);
    expect(truncated).toBe(true);
    expect(text).not.toContain("15 Mar 2026");
    expect(text).toContain("Rs.733.00");

    const r = extractFinancialEmail({
      messageId: "msg-real-mime-pairing",
      senderAddress: "alerts@hdfcbank.com",
      subject: "Account notice",
      receivedAt: "2026-03-15T10:00:00+05:30",
      bodyText: text,
      bodyTruncated: truncated,
    });

    // The amount survives and is correctly extracted...
    expect(r.amount.kind).toBe("present");
    if (r.amount.kind === "present") expect(r.amount.value.minorUnits).toBe(73300n);
    // ...but the ONLY date left standing is the unrelated login date, not
    // the real 15-Mar-2026 transaction date (cut away by the MIME-level
    // cap). This is the mis-pairing risk, reproduced through the actual
    // production code path, not a parse.ts-only direct call — intentionally
    // NOT fixed here (see the comment above this test).
    expect(r.occurredAt.kind).toBe("present");
    if (r.occurredAt.kind === "present") {
      expect(r.occurredAt.value).toBe("2026-01-01");
      expect(r.occurredAt.value).not.toBe("2026-03-15");
    }
    // FIXED: this real truncation event IS now flagged to the reviewer.
    expect(r.warnings).toContain("body_truncated");
  });
});

// ---------------------------------------------------------------------------
// HTML-to-text conversion
// ---------------------------------------------------------------------------

describe("getGmailMessageText — HTML-to-text conversion", () => {
  it("prefers text/plain over text/html in a multipart/alternative", async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse(200, {
        payload: {
          mimeType: "multipart/alternative",
          parts: [makeMimePayload("text/plain", "Plain body"), makeMimePayload("text/html", "<p>HTML body</p>")],
        },
      }),
    );
    const { text } = await getGmailMessageText("tok", "msg-alt-1");
    expect(text).toContain("Plain body");
    expect(text).not.toContain("HTML body");
  });

  it("falls back to the converted text/html part when multipart/alternative has no text/plain", async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse(200, {
        payload: {
          mimeType: "multipart/alternative",
          parts: [makeMimePayload("text/html", "<p>Only HTML body</p>")],
        },
      }),
    );
    const { text } = await getGmailMessageText("tok", "msg-alt-2");
    expect(text).toContain("Only HTML body");
    expect(text).not.toContain("<p>");
  });

  it("drops <script> and <style> blocks entirely, including their content", async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse(200, {
        payload: makeMimePayload(
          "text/html",
          "<style>.amount{color:red;font-size:99px}</style><script>alert('x')</script><p>Rs.20 debited</p>",
        ),
      }),
    );
    const { text } = await getGmailMessageText("tok", "msg-style");
    expect(text).toContain("Rs.20 debited");
    expect(text).not.toContain("color:red");
    expect(text).not.toContain("alert(");
    expect(text).not.toContain("99px");
  });

  it("turns block-level tags into whitespace instead of gluing adjacent words together", async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse(200, {
        payload: makeMimePayload("text/html", "<div>Rs.20<br>debited</div><table><tr><td>from account</td></tr></table>"),
      }),
    );
    const { text } = await getGmailMessageText("tok", "msg-block");
    expect(text).not.toContain("Rs.20debited");
    expect(text).toContain("Rs.20 debited");
    expect(text).toContain("debited from account");
  });

  it("stays fast on a huge run of '<' with no matching '>' (regression guard)", async () => {
    // A naive /<[^>]*>/g took ~90.7s at 200k such characters (measured
    // separately); the indexOf-based scanner must stay linear.
    const adversarial = "<".repeat(200_000);
    fetchMock.mockResolvedValueOnce(mockResponse(200, { payload: makeMimePayload("text/html", adversarial) }));
    const start = performance.now();
    await getGmailMessageText("tok", "msg-adversarial-1");
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(500);
  });

  it("stays fast on many unterminated <script> tags (regression guard)", async () => {
    // A naive lazy [\s\S]*? closing-tag search took ~234ms at just 8,000
    // occurrences and scaled super-linearly; the indexOf-based scanner
    // must stay linear even at a much larger count.
    const adversarial = "<script>".repeat(50_000);
    fetchMock.mockResolvedValueOnce(mockResponse(200, { payload: makeMimePayload("text/html", adversarial) }));
    const start = performance.now();
    await getGmailMessageText("tok", "msg-adversarial-2");
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(500);
  });

  it("extracts amount/date/account-suffix end-to-end from a realistic HTML-templated alert", async () => {
    const rawHtml = [
      "<html>",
      "<head>",
      "<style>",
      "  body { font-family: Arial, sans-serif; color: #333333; }",
      "  .amount { font-weight: bold; color: #cc0000; }",
      "  @media (max-width: 600px) { .container { width: 100% !important; } }",
      "</style>",
      "</head>",
      "<body>",
      '<table role="presentation" width="600" cellpadding="0" cellspacing="0">',
      "<tr><td>",
      "<p>Dear Customer,</p>",
      "<p>Rs.350.00 debited from your account ending 7788 on 20 Dec 2026 via UPI.</p>",
      "<p>UPI transaction reference: 112233445566.</p>",
      "</td></tr>",
      "<tr><td>",
      '<p style="font-size:10px;color:#999999;">If this was not you, contact us immediately.',
      "Never share your OTP or PIN with anyone.<br>This is an automated message, please do not reply.</p>",
      "</td></tr>",
      "</table>",
      "</body>",
      "</html>",
    ].join("\n");
    fetchMock.mockResolvedValueOnce(mockResponse(200, { payload: makeMimePayload("text/html", rawHtml) }));
    const { text } = await getGmailMessageText("tok", "msg-html-template");

    expect(text).not.toContain("<");
    expect(text).not.toContain("color:red");
    expect(text).not.toContain("font-family");

    const r = extractFinancialEmail({
      messageId: "msg-html-template",
      senderAddress: "alerts@example-bank.test",
      subject: "Debit alert",
      receivedAt: "2026-12-20T10:00:00+05:30",
      bodyText: text,
    });
    expect(r.eventType).toBe("upi_payment");
    expect(r.amount.kind).toBe("present");
    if (r.amount.kind === "present") expect(r.amount.value.minorUnits).toBe(35000n);
    expect(r.instrument.kind).toBe("present");
    if (r.instrument.kind === "present") expect(r.instrument.value.last4).toBe("7788");
    expect(r.occurredAt.kind).toBe("present");
    if (r.occurredAt.kind === "present") expect(r.occurredAt.value).toBe("2026-12-20");
  });

  it("processes multiple independent messages, one pathological, without the pathological message affecting its siblings' results", async () => {
    // Phase 5 required adversarial category: "one failed/pathological message
    // does not poison a batch". Two legitimate messages sandwich one with a
    // huge run of unmatched '<' (the same adversarial shape as the regression
    // guard above); each message is an independent getGmailMessageText call
    // (as the real extraction pass makes one call per message id), so this
    // confirms there is no shared/leaked state across calls.
    const normal1 = "<p>Rs.10.00 debited from account ending 1111 via UPI on 01 Dec 2026.</p>";
    const adversarial = "<".repeat(200_000);
    const normal2 = "<p>Rs.20.00 debited from account ending 2222 via UPI on 02 Dec 2026.</p>";
    fetchMock
      .mockResolvedValueOnce(mockResponse(200, { payload: makeMimePayload("text/html", normal1) }))
      .mockResolvedValueOnce(mockResponse(200, { payload: makeMimePayload("text/html", adversarial) }))
      .mockResolvedValueOnce(mockResponse(200, { payload: makeMimePayload("text/html", normal2) }));

    const start = performance.now();
    const { text: text1 } = await getGmailMessageText("tok", "batch-1");
    const { text: text2 } = await getGmailMessageText("tok", "batch-2-adversarial");
    const { text: text3 } = await getGmailMessageText("tok", "batch-3");
    const elapsed = performance.now() - start;

    expect(elapsed).toBeLessThan(500);
    expect(text1).toContain("Rs.10.00 debited");
    expect(text3).toContain("Rs.20.00 debited");

    const r1 = extractFinancialEmail({
      messageId: "batch-1", senderAddress: "alerts@example-bank.test", subject: "Alert",
      receivedAt: "2026-12-01T10:00:00+05:30", bodyText: text1,
    });
    const r3 = extractFinancialEmail({
      messageId: "batch-3", senderAddress: "alerts@example-bank.test", subject: "Alert",
      receivedAt: "2026-12-02T10:00:00+05:30", bodyText: text3,
    });
    expect(r1.amount.kind).toBe("present");
    if (r1.amount.kind === "present") expect(r1.amount.value.minorUnits).toBe(1000n);
    expect(r3.amount.kind).toBe("present");
    if (r3.amount.kind === "present") expect(r3.amount.value.minorUnits).toBe(2000n);
    void text2;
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
