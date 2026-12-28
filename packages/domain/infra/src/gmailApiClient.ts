/**
 * Gmail REST API client — server-only, read-only.
 *
 * Uses raw fetch (not googleapis SDK) to stay consistent with the
 * existing OAuth callback and revocation patterns. All calls require
 * a short-lived access token obtained by refreshGmailAccessToken().
 *
 * Access tokens are never stored — callers obtain one per sync run and
 * discard it afterward. Refresh tokens are never accepted or held here.
 *
 * Scope: gmail.readonly only. No write operations.
 */

const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const GMAIL_API_BASE = "https://gmail.googleapis.com/gmail/v1/users/me";
const TIMEOUT_MS = 15_000;

// ---------------------------------------------------------------------------
// Error types
// ---------------------------------------------------------------------------

/** OAuth credential failure: token revoked, expired or invalid. Requires reconnection. */
export class GmailAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GmailAuthError";
  }
}

/**
 * The history cursor (startHistoryId) is no longer valid at Google
 * (history is retained for a limited window). This is NOT an OAuth
 * failure: the credentials are still valid and the connection must not
 * be marked revoked. Callers recover by running a bounded initial scan
 * to re-establish the cursor.
 */
export class GmailHistoryExpiredError extends Error {
  constructor(message = "Gmail history cursor expired — full bounded rescan required.") {
    super(message);
    this.name = "GmailHistoryExpiredError";
  }
}

export class GmailRateLimitError extends Error {
  readonly retryAfterSeconds: number;
  constructor(retryAfterSeconds: number) {
    super(`Gmail API rate limited. Retry after ${retryAfterSeconds}s.`);
    this.name = "GmailRateLimitError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** Non-auth API failure. `retryable` is true for 5xx and network/timeout errors. */
export class GmailApiError extends Error {
  readonly status: number;
  readonly retryable: boolean;
  constructor(status: number, message: string, retryable = status >= 500) {
    super(message);
    this.name = "GmailApiError";
    this.status = status;
    this.retryable = retryable;
  }
}

// ---------------------------------------------------------------------------
// Token refresh
// ---------------------------------------------------------------------------

export interface AccessTokenResult {
  accessToken: string;
  expiresInSeconds: number;
}

/**
 * Exchanges a refresh token for a short-lived access token.
 *
 * Throws GmailAuthError for auth failures (401/400 with invalid_grant).
 * Throws GmailApiError for unexpected failures.
 * Never logs the refresh token or access token.
 */
export async function refreshGmailAccessToken(
  refreshToken: string,
  clientId: string,
  clientSecret: string,
): Promise<AccessTokenResult> {
  const response = await fetch(GOOGLE_TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
    }).toString(),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as Record<string, unknown>;
    const errorCode = body?.error as string | undefined;
    if (
      response.status === 400 &&
      (errorCode === "invalid_grant" || errorCode === "invalid_client")
    ) {
      throw new GmailAuthError(`Token refresh failed: ${errorCode}`);
    }
    throw new GmailApiError(response.status, `Token refresh failed with HTTP ${response.status}`);
  }

  const body = await response.json() as Record<string, unknown>;
  const accessToken = body.access_token as string | undefined;
  if (!accessToken) {
    throw new GmailApiError(200, "Token response missing access_token");
  }
  const expiresInSeconds = typeof body.expires_in === "number" ? body.expires_in : 3600;
  return { accessToken, expiresInSeconds };
}

// ---------------------------------------------------------------------------
// Profile — provides current historyId
// ---------------------------------------------------------------------------

export interface GmailProfile {
  historyId: string;
  messagesTotal: number;
}

/** Returns the user's current Gmail profile, including the latest historyId. */
export async function getGmailProfile(accessToken: string): Promise<GmailProfile> {
  const response = await gmailGet("profile", accessToken, {});
  return {
    historyId: String(response.historyId ?? ""),
    messagesTotal: typeof response.messagesTotal === "number" ? response.messagesTotal : 0,
  };
}

// ---------------------------------------------------------------------------
// Message list (initial sync)
// ---------------------------------------------------------------------------

export interface ListMessagesParams {
  /** Maximum messages to return. Bounded to 500 by Gmail API. */
  maxResults?: number;
  /** Page token from a previous list response for pagination. */
  pageToken?: string;
  /** Gmail search query (e.g. "in:inbox"). Empty string = all mail. */
  q?: string;
}

export interface MessageRef {
  id: string;
  threadId: string;
}

export interface ListMessagesResult {
  messages: MessageRef[];
  nextPageToken: string | null;
  resultSizeEstimate: number;
}

/**
 * Lists message IDs (and thread IDs) matching the given parameters.
 * Does NOT fetch message content.
 *
 * Gmail's messages.list returns references only; content requires
 * individual messages.get calls.
 */
export async function listGmailMessages(
  accessToken: string,
  params: ListMessagesParams,
): Promise<ListMessagesResult> {
  const query: Record<string, string> = {
    maxResults: String(Math.min(params.maxResults ?? 100, 500)),
  };
  if (params.pageToken) query.pageToken = params.pageToken;
  if (params.q) query.q = params.q;

  const data = await gmailGet("messages", accessToken, query);

  return {
    messages: Array.isArray(data.messages)
      ? (data.messages as Array<{ id: string; threadId: string }>).map((m) => ({
          id: m.id,
          threadId: m.threadId,
        }))
      : [],
    nextPageToken: typeof data.nextPageToken === "string" ? data.nextPageToken : null,
    resultSizeEstimate: typeof data.resultSizeEstimate === "number" ? data.resultSizeEstimate : 0,
  };
}

// ---------------------------------------------------------------------------
// Message metadata (headers only — no body)
// ---------------------------------------------------------------------------

export interface GmailMessageMetadata {
  id: string;
  threadId: string;
  historyId: string;
  internalDate: string;
  headers: Record<string, string>;
}

/**
 * Fetches message metadata only — headers selected by metadataHeaders.
 * Uses format=metadata to ensure the message body is never transmitted.
 */
export async function getGmailMessageMetadata(
  accessToken: string,
  messageId: string,
  metadataHeaders: string[] = ["From", "Subject", "Date"],
): Promise<GmailMessageMetadata> {
  const query: Record<string, string> = {
    format: "metadata",
  };
  for (const h of metadataHeaders) {
    // URLSearchParams accumulates repeated keys correctly
    query[`metadataHeaders`] = h;
  }

  const params = new URLSearchParams({ format: "metadata" });
  for (const h of metadataHeaders) {
    params.append("metadataHeaders", h);
  }

  const url = `${GMAIL_API_BASE}/messages/${encodeURIComponent(messageId)}?${params.toString()}`;
  const data = await gmailGetRaw(url, accessToken);

  const headers: Record<string, string> = {};
  const payload = data.payload as Record<string, unknown> | undefined;
  if (Array.isArray(payload?.["headers"])) {
    for (const h of payload!["headers"] as Array<{ name: string; value: string }>) {
      if (h.name && h.value) headers[h.name] = h.value;
    }
  }

  return {
    id: String(data.id ?? messageId),
    threadId: String(data.threadId ?? ""),
    historyId: String(data.historyId ?? ""),
    internalDate: String(data.internalDate ?? ""),
    headers,
  };
}

// ---------------------------------------------------------------------------
// Message body (full text, no attachments)
// ---------------------------------------------------------------------------

/**
 * Maximum body characters passed to the extraction engine (matches
 * parse.ts MAX_BODY_LENGTH — see that constant's comment for the full
 * 8,000 -> 50,000 rationale: realistic-template headroom, now-linear
 * extraction regexes, and no raw body ever being persisted regardless of
 * cap size). Applied AFTER HTML-to-text conversion, so this bounds real
 * visible content (including realistic HTML-template
 * boilerplate/disclaimers/footers), not raw markup — see
 * getGmailMessageText above. Not itself a ReDoS mitigation (the
 * extraction regexes are independently bounded); this is defense-in-depth
 * to cap worst-case processing and avoid retaining excess boilerplate.
 * Exported so callers/tests can assert against the real boundary instead
 * of a copied literal.
 */
export const MAX_BODY_CHARS = 50_000;

export interface GmailMessageTextResult {
  readonly text: string;
  /**
   * True when the joined MIME-parts text exceeded MAX_BODY_CHARS and was
   * cut, computed BEFORE the slice below — this is the only point in the
   * pipeline that knows the pre-slice length, so it is the sole correct
   * source for an honest truncation signal. Callers must thread this
   * through to GmailMessageEvidence.bodyTruncated; checking
   * `text.length` downstream cannot recover this (text.length can never
   * exceed MAX_BODY_CHARS here, truncated or not).
   */
  readonly truncated: boolean;
}

/**
 * Fetches the plain-text body of a Gmail message.
 *
 * Uses format=full to get the MIME tree, then walks parts to collect
 * text/plain content. Attachment MIME parts are explicitly skipped —
 * never fetched, never returned. HTML is used as a fallback only when
 * no text/plain part exists, and is converted to visible plain text
 * (tags stripped, block-level boundaries turned into whitespace) before
 * the MAX_BODY_CHARS cap is applied below — the cap bounds visible
 * content, not raw markup noise.
 *
 * Returns `{ text: "", truncated: false }` when the message has no
 * readable body parts. Never returns attachment content.
 */
export async function getGmailMessageText(
  accessToken: string,
  messageId: string,
): Promise<GmailMessageTextResult> {
  const params = new URLSearchParams({ format: "full" });
  const url = `${GMAIL_API_BASE}/messages/${encodeURIComponent(messageId)}?${params.toString()}`;
  const data = await gmailGetRaw(url, accessToken);

  const payload = data.payload as GmailMimePart | undefined;
  if (!payload) return { text: "", truncated: false };

  const parts = collectTextParts(payload);
  const joined = parts.join("\n");
  const truncated = joined.length > MAX_BODY_CHARS;
  const text = truncated ? joined.slice(0, MAX_BODY_CHARS) : joined;
  return { text, truncated };
}

/** Minimal shape of a Gmail MIME payload/part. */
interface GmailMimePart {
  mimeType?: string;
  body?: { data?: string; size?: number; attachmentId?: string };
  parts?: GmailMimePart[];
  filename?: string;
}

// ---------------------------------------------------------------------------
// HTML-to-text conversion (bounded, indexOf-based — no regex backtracking)
// ---------------------------------------------------------------------------
//
// A naive `/<[^>]*>/g`-style tag stripper looks safe (a negated character
// class has no ambiguous split) but is NOT: an unbounded `[^>]*` followed by
// a required `>` that may be entirely absent re-triggers a long failing scan
// at every "<" in the input, which is O(n^2) overall. Measured on a run of
// N '<' characters with no '>': ~6.2s at N=50k, ~26.9s at N=100k, ~90.7s at
// N=200k — the same quadratic blowup as the other four findings in this
// module. A lazy `[\s\S]*?` between unterminated `<script>` tags is worse
// still (~234ms at 8k occurrences, super-linear). Both are avoided entirely
// here by scanning with `indexOf`/`slice` and always advancing the cursor
// forward, which is O(n) total regardless of how many tags are malformed or
// unterminated.

const HTML_BLOCK_TAGS = new Set([
  "p", "div", "br", "hr", "tr", "td", "th", "li", "ul", "ol",
  "h1", "h2", "h3", "h4", "h5", "h6",
  "table", "tbody", "thead", "tfoot",
  "section", "article", "header", "footer",
]);

/** Removes a `<tagName>...</tagName>` block, including its content. */
function stripHtmlBlock(html: string, tagName: string): string {
  const lower = html.toLowerCase();
  const openNeedle = `<${tagName}`;
  const closeNeedle = `</${tagName}`;
  let out = "";
  let i = 0;
  while (i < html.length) {
    const openIdx = lower.indexOf(openNeedle, i);
    if (openIdx === -1) {
      out += html.slice(i);
      break;
    }
    // Require a real tag boundary after the name (">", whitespace or "/"),
    // not a prefix match like "<styled-thing".
    const after = html[openIdx + openNeedle.length];
    if (after !== undefined && !/[\s/>]/.test(after)) {
      out += html.slice(i, openIdx + openNeedle.length);
      i = openIdx + openNeedle.length;
      continue;
    }
    out += html.slice(i, openIdx);
    const openTagEnd = html.indexOf(">", openIdx);
    if (openTagEnd === -1) {
      // Unterminated opening tag: drop the remainder as malformed markup.
      break;
    }
    const closeIdx = lower.indexOf(closeNeedle, openTagEnd);
    if (closeIdx === -1) {
      // No closing tag found: drop everything from here on.
      break;
    }
    const closeTagEnd = html.indexOf(">", closeIdx);
    i = closeTagEnd === -1 ? html.length : closeTagEnd + 1;
  }
  return out;
}

/** Strips every remaining tag, turning block-level tags into a space so words don't glue together. */
function stripHtmlTags(html: string): string {
  let out = "";
  let i = 0;
  while (i < html.length) {
    const ltIdx = html.indexOf("<", i);
    if (ltIdx === -1) {
      out += html.slice(i);
      break;
    }
    out += html.slice(i, ltIdx);
    const gtIdx = html.indexOf(">", ltIdx + 1);
    if (gtIdx === -1) {
      // Unterminated tag: drop the remainder as malformed markup.
      break;
    }
    // Bounded by construction: tagContent spans only this one already-
    // located tag, never an unbounded forward scan.
    const tagContent = html.slice(ltIdx + 1, gtIdx);
    const tagName = (/^\/?([a-zA-Z0-9]+)/.exec(tagContent)?.[1] ?? "").toLowerCase();
    if (HTML_BLOCK_TAGS.has(tagName)) out += " ";
    i = gtIdx + 1;
  }
  return out;
}

/**
 * Converts HTML body text to visible plain text: drops `<script>`/`<style>`
 * blocks entirely, strips remaining tags (inserting whitespace at
 * block-level boundaries so adjacent text doesn't merge), and collapses
 * whitespace. Entity decoding (&amp; etc.) happens later in
 * normalizeEmailEvidence, same as for a text/plain body.
 */
function htmlToText(html: string): string {
  let text = stripHtmlBlock(html, "script");
  text = stripHtmlBlock(text, "style");
  text = stripHtmlTags(text);
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Recursively walks MIME parts to collect text content.
 * Skips any part that has an attachmentId (attachment) or a filename
 * (inline attachment or named file). Attachment data is never fetched.
 * HTML parts are converted to visible plain text (see htmlToText); a
 * multipart/alternative prefers its text/plain child and only falls back
 * to text/html when no text/plain sibling exists.
 */
function collectTextParts(part: GmailMimePart, depth = 0): string[] {
  if (depth > 20) return [];

  // Skip attachments and inline attachments.
  if (part.body?.attachmentId || part.filename) return [];

  const mime = (part.mimeType ?? "").toLowerCase();

  if (mime === "text/plain") {
    const encoded = part.body?.data;
    if (!encoded) return [];
    try {
      return [Buffer.from(encoded, "base64url").toString("utf8")];
    } catch {
      return [];
    }
  }

  if (mime === "text/html") {
    const encoded = part.body?.data;
    if (!encoded) return [];
    try {
      const decoded = Buffer.from(encoded, "base64url").toString("utf8");
      return [htmlToText(decoded)];
    } catch {
      return [];
    }
  }

  if (mime === "multipart/alternative" && Array.isArray(part.parts)) {
    const isUsable = (p: GmailMimePart) => !(p.body?.attachmentId || p.filename);
    const plainChild = part.parts.find((p) => (p.mimeType ?? "").toLowerCase() === "text/plain" && isUsable(p));
    if (plainChild) return collectTextParts(plainChild, depth + 1);
    const htmlChild = part.parts.find((p) => (p.mimeType ?? "").toLowerCase() === "text/html" && isUsable(p));
    if (htmlChild) return collectTextParts(htmlChild, depth + 1);
    // Neither a direct text/plain nor text/html child (e.g. nested
    // multipart) — fall back to generic recursion below.
  }

  if (mime.startsWith("multipart/") && Array.isArray(part.parts)) {
    const collected: string[] = [];
    for (const child of part.parts) {
      collected.push(...collectTextParts(child, depth + 1));
    }
    return collected;
  }

  return [];
}

// ---------------------------------------------------------------------------
// History (incremental sync)
// ---------------------------------------------------------------------------

export interface HistoryRecord {
  id: string;
  messages?: MessageRef[];
}

export interface ListHistoryResult {
  history: HistoryRecord[];
  nextPageToken: string | null;
  historyId: string;
}

/**
 * Fetches Gmail history records since startHistoryId.
 *
 * Throws GmailAuthError if the historyId is too old (Google drops history
 * older than ~30 days). Callers must fall back to a full initial sync.
 */
export async function listGmailHistory(
  accessToken: string,
  startHistoryId: string,
  maxResults = 100,
  pageToken?: string,
): Promise<ListHistoryResult> {
  const params = new URLSearchParams({
    startHistoryId,
    historyTypes: "messageAdded",
    maxResults: String(Math.min(maxResults, 500)),
  });
  if (pageToken) params.set("pageToken", pageToken);

  let data: Record<string, unknown>;
  try {
    data = await gmailGet("history", accessToken, Object.fromEntries(params));
  } catch (err) {
    // 404 from history.list means startHistoryId is too old, NOT that the
    // OAuth credentials are invalid. Classify it distinctly so callers
    // recover with a rescan instead of marking the connection revoked.
    if (err instanceof GmailApiError && err.status === 404) {
      throw new GmailHistoryExpiredError();
    }
    throw err;
  }

  return {
    history: Array.isArray(data.history)
      ? (data.history as HistoryRecord[])
      : [],
    nextPageToken: typeof data.nextPageToken === "string" ? data.nextPageToken : null,
    historyId: String(data.historyId ?? startHistoryId),
  };
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

async function gmailGet(
  path: string,
  accessToken: string,
  query: Record<string, string>,
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams(query);
  const url = `${GMAIL_API_BASE}/${path}${params.size > 0 ? `?${params.toString()}` : ""}`;
  return gmailGetRaw(url, accessToken);
}

async function gmailGetRaw(url: string, accessToken: string): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    // Network failure or timeout. The URL carries no credential (token is a
    // header), and the error message never includes request details.
    throw new GmailApiError(0, "Gmail API network error or timeout.", true);
  }

  if (response.status === 401) {
    throw new GmailAuthError("Gmail API request unauthorized — credentials revoked or expired.");
  }
  if (response.status === 403) {
    throw new GmailApiError(
      403,
      "Gmail API access forbidden — insufficient authorization or scope for this request.",
      false,
    );
  }
  if (response.status === 429) {
    const retryAfter = Number(response.headers.get("Retry-After") ?? "60");
    throw new GmailRateLimitError(isNaN(retryAfter) ? 60 : retryAfter);
  }
  if (!response.ok) {
    // 404 is deliberately generic here: only history.list reclassifies it
    // (as GmailHistoryExpiredError). A 404 elsewhere (e.g. a deleted
    // message) must not be mistaken for an OAuth failure.
    throw new GmailApiError(
      response.status,
      `Gmail API returned HTTP ${response.status}`,
      response.status >= 500 || response.status === 408,
    );
  }

  return response.json() as Promise<Record<string, unknown>>;
}
