# MCP client compatibility

Documentation review dated 2027-01-02. **No client was run against this server.** Everything below comes from published pages or from reading repository code.

- **D** = Documented on an official page (numbers refer to [Sources](#sources)).
- **N** = Not documented / unknown on the pages read. This also covers our own inferences, marked "inference". N does not mean unsupported.

## Server as read

Several of these files were uncommitted and changing during the review, so recheck before relying on this section.

- `apps/web/app/api/mcp/route.ts`: Streamable HTTP, `sessionIdGenerator: undefined`, `enableJsonResponse`, new server per request. `@modelcontextprotocol/sdk` 1.32.3 (latest protocol 2025-11-25).
- OAuth: authorization code + PKCE S256, Dynamic Client Registration (DCR), public client. Also manual bearer tokens.
- `server.ts` / `instructions.ts`: tool annotations (no `title`) and server `instructions`. No resources, prompts or `outputSchema` found.
- `tools/consent.ts`: `confirmMcpAction` executes the proposal immediately on all transports. A small set of web-only operations (transfers, privacy settings, profile) return a web approval link instead.
- `apps/mcp-server` (stdio) needs the service-role key. **Customers cannot use it**, so only remote HTTP counts below.

## Matrix: ChatGPT and Claude

| | ChatGPT (custom MCP plugin) | claude.ai connectors | Claude Desktop | Claude Code |
|---|---|---|---|---|
| Remote Streamable HTTP | D: SSE and streaming HTTP [O1] | D [C1] | D: remote connectors connect from Anthropic's cloud. Local `claude_desktop_config.json` servers are a separate mechanism [C6] | D: `--transport http` [C4] |
| OAuth / other auth | D: OAuth (predefined, CIMD, DCR), none, or mixed. PKCE S256 [O1][O3]. Static bearer header: N (not among the listed options) | D: 2025-03-26 to 2025-11-25 auth specs, DCR, CIMD, static headers [C1][C2] | D: as claude.ai for connectors [C1] | D: OAuth (DCR, CIMD, preconfigured) and `--header` [C4] |
| Tool list changes | D: user selects **Refresh**, then starts a new chat [O2]. Workspace "dynamic tools" discover per member; admins control new tools [O5]. `list_changed`: N | D: manual **Refresh tools list**; some changes can take about two hours [C7] (page is about MCP Apps entry points). `list_changed`, reconnect rules: N | Connectors: as claude.ai. Local servers: N | D: `list_changed` refreshes tools, prompts, resources (tools only with `-p`); reconnect via `/mcp` [C4] |
| Write confirmation | D: writes confirm by default; no `readOnlyHint` means write. User can remember a choice for the conversation [O1] | D: per-tool Always allow / Needs approval / Blocked. In **Auto** mode a "Needs approval" tool can run without asking [C5] | D: as claude.ai [C5]. Local servers ask for approval [M7] | D: permission prompts and rules; some modes skip them. `_meta["anthropic/requiresUserInteraction"]` forces a prompt every call [C4][C8] |
| Server gets proof of approval | N | N | N | N |
| Annotations | D: `readOnlyHint`, `destructiveHint`, `openWorldHint` [O1][O4] | D: hints can drive confirmation; directory requires `title` plus hint [C9] | D: same connector behaviour [C9] | D: `readOnlyHint`, `idempotentHint` [C4] |
| Elicitation, 2025-11-25 (server-initiated) | Form: D for "direct MCP connections" [O6]; whether that includes a web custom plugin: N. URL: N | D: "don't rely on forms or links" [C3] | Connectors: same [C3]. Local: N | D: form and URL for user-configured servers (v2.1.287+); form only for claude.ai connectors [C4] |
| Elicitation, 2026-07-28 (MRTR) | Form: D, with an `openai/elicitation` extension; required for "OpenAI-registered" servers [O6]. URL: N | D: form and URL in chat (web, desktop, mobile) [C3] | D [C3] | D: form and URL, interactive sessions; nobody answers in `-p` [C3][C4] |
| Resources / prompts | Resources: D for UI and app use [O6][O7]. Prompts: N | D: both. No subscriptions or sampling [C1] | D: as claude.ai [C1] | D: `@` mentions; prompts as slash commands [C4] |
| Server `instructions` | D: used; keep first 512 characters self-contained [O1] | N | N | D: used, cut at 4,096 characters [C4] |
| Structured output | D: `structuredContent`, `outputSchema` [O4] | N (mentioned only for file downloads) | N | N |

## Matrix: Gemini and a generic client

The three Gemini products are documented separately. Do not carry a claim from one to another.

| | Gemini CLI | Gemini API (Interactions) | Gemini app (consumer) | Generic spec client |
|---|---|---|---|---|
| Remote Streamable HTTP | D: `httpUrl` [G1] | D: Streamable HTTP only, no SSE; no `-` in server names [G3] | D: custom app by MCP URL [G4]. Transport variant: N | D [M10] |
| OAuth / other auth | D: discovery, DCR, custom headers; checks `iss` per RFC 9207 [G1] | D: `headers` you supply [G3]. OAuth flow: N | D: DCR, or enter client credentials [G4]. Static bearer: N | D: authorization is optional; when used, OAuth 2.1 [M6] |
| Tool list changes | D: `/mcp reload` re-discovers [G2]. `list_changed`: N | N. `allowed_tools` can restrict [G3] | D: "Sync schema" in Developer Mode only [G6]. Ordinary users: N | D: 2025-11-25 `list_changed` needs a server stream; 2026-07-28 uses `subscriptions/listen` and `ttlMs` [M1][M4] |
| Write confirmation | D: prompts unless `trust` or allow-listed [G1] | N (no approval field listed) [G3] | D: manual confirmation for write actions [G4] | D: human in the loop is a SHOULD [M4] |
| Server gets proof of approval | N | N | N | N |
| Annotations | N | N | D: `readOnlyHint` / `destructiveHint` inform confirmation [G5][G6] | D: untrusted unless the server is trusted [M4] |
| Elicitation, 2025-11-25 | N | N | N | D: optional client capability, form and URL [M2] |
| Elicitation, 2026-07-28 | N | N | N | D: optional capability, via MRTR [M3][M5] |
| Resources / prompts | D: both [G1] | N | Resources: D only for optional `ui://` UI [G5]. Prompts: N | D: defined server features [M11][M12] |
| Server `instructions` | D: appended to system instructions [G1] | N | D: recommended for routing [G5] | D: optional guidance [M8] |
| Structured output | N (rich content blocks are documented [G1]) | N | N | D: `structuredContent`, `outputSchema` [M4] |

Availability limits (D):

- Gemini app custom apps: US, 18+, personal Google account, History on, English only; connect on web, then use on web and mobile [G4].
- Gemini CLI: free and Google AI Pro/Ultra access moved to Antigravity CLI on 2026-06-18 [G7]. Antigravity was not reviewed.

## What this means for this server

1. **No reviewed client gives the server proof that a person approved.** The write-scoped MCP session creation in Settings → MCP is the authorization. The direct-action model accepts this by design; `AGENTS.md §11` documents the decision.
2. **Invariant resolved.** `AGENTS.md` now reflects the direct-action model: the MCP session is authorization; `confirmMcpAction` executes immediately for non-web-only operations.
3. **Remote elicitation is not reachable today** (inference from code): a fresh server never saw `initialize` and has no stream to send a request on, so remote calls should end at the web approval link.
4. **Instructions:** 2,040 characters; the approval rule starts around character 813, outside the 512 ChatGPT guidance asks to be self-contained [O1]. Move it to the top.
5. **Rate limit:** 30 requests/min keyed by IP. Hosted clients connect from vendor addresses [C6][O3], so users may share a bucket (inference).
6. **OAuth gaps** (from code; effect on clients N):
   - No refresh tokens; access tokens last 90 days, then users sign in again.
   - No CIMD; clients must use DCR.
   - Redirect URIs match exactly. Claude asks for port-agnostic loopback matching for Claude Code (D [C2]).
   - No RFC 9207 `iss`. Gemini CLI accepts that when support is not advertised (D [G1]).
7. **Tool updates:** plan for users to refresh by hand. Keep names and schemas backward compatible (D [O4]). A stateless JSON server cannot push `list_changed`.
8. **GET:** in SDK 1.30.0, `GET` with `Accept: text/event-stream` appears to open a stream even when stateless; on serverless it may hang until timeout (inference). The spec allows 405 [M9].

## In-chat approval on the remote stateless transport

2025-11-25 elicitation is a server-to-client request, which needs a live stream and a route for the reply. This design has neither (inference; see [S3]). The fit is 2026-07-28 **MRTR**: the tool returns `input_required`, and the client retries the call with the answer (D [M3]).

**SDK status (D)**

- `@modelcontextprotocol/sdk` 1.x stops at 2025-11-25 [C3].
- v2 is the stable line: `@modelcontextprotocol/server` 2.0.0 released 2026-07-27, 2.6.0 latest; Node 20+, Zod `^4.2.0` (repo has `^4.4.3`) [S1][S5].
- v1.x fixes are promised for **at least six months after v2**, so that minimum ends about **2027-01-27** [S1]. Migrating matters regardless of elicitation.

**Work needed**

1. Migrate the route and stdio server to `@modelcontextprotocol/server`. `createMcpHandler` serves 2026-07-28 and, by default, 2025 clients statelessly; their `GET`/`DELETE` get 405 [S3][S4]. Claude advises keeping older versions served [C3].
2. Rewrite `confirmMcpAction` to return `inputRequired(...)`. `elicitInput` throws on 2026-07-28 [S2].
3. Check the elicitation capability on every request [C3][M3].
4. For legacy requests, return the web link. The SDK shim needs a live session to push requests [S4].
5. Treat `requestState` and `inputResponses` as untrusted. Sign state (`createRequestStateCodec`, HMAC), bind user, session, proposal and expiry, and keep single execution in the database [M3][S2]. A new signing secret needs owner authorization.
6. Handle no answer, cancel and decline. Claude advises planning for 90 seconds in chat (60 in Claude Code on the web) [C3].
7. ChatGPT: its extension puts the form schema in `_meta["openai/elicitation"]` and requires that extension capability [O6]. Whether a plain core form renders is N.

**Documented 2026-07-28 support:** claude.ai, Claude Desktop, Claude mobile and Claude Code (form and URL) [C3]; ChatGPT (form, via the extension) [O6]. Gemini CLI, Gemini API and Gemini app: N.

**Recommended option:** use **URL-mode** elicitation that opens the existing signed-in approval page, then read the proposal status from the database on retry. This keeps confirmation in the Spenmate UI, so the server does not rely on the client's word. Claude documents it [C3]; elsewhere keep the plain link. A form "Approve" checkbox is the weaker option (point 1 above).

## Owner decisions, 2027-01-02

- **SDK "v2" does not exist.** The MCP SDK is a single 1.x series. Earlier planning notes that referenced "v2" were an error. The actual migration is `@modelcontextprotocol/sdk` 1.30.0 → 1.32.3, which is now complete.
- **Direct-action model adopted.** `confirmMcpAction` now executes proposals immediately on all transports — no elicitation prompt, no web approval page required for standard operations. The write-scoped MCP session the user creates in Settings → MCP is the authorization. See `AGENTS.md §11` for the full consent model.
- **All clients (stdio and remote HTTP) behave identically** for the direct-action path. The former distinction between "stdio clients can use elicitation, remote gets a web link" no longer applies. Both transports execute immediately for supported operations.
- **Web-only operations** (`WEB_ONLY_COMMAND_TYPES`: transfer, reverseRefund, updatePrivacyMode, revokeMcpSession, updateProfile) still return an approval link on every transport. These require explicit per-action web confirmation.
- **Session binding enforced at TypeScript and SQL layers.** Only the proposing session can confirm its own proposals. Revocation immediately blocks all outstanding proposals from that session.
- The identity-guard migration (`20270102100002`) ships as part of this MCP release, not on its own.

## Sources

OpenAI
- [O1] <https://developers.openai.com/api/docs/guides/custom-mcp-server>: adding a server, transports, auth, refresh, instructions, write confirmation.
- [O2] <https://developers.openai.com/plugins/deploy/connect-chatgpt>: refresh after metadata changes, then new conversation.
- [O3] <https://developers.openai.com/plugins/build/auth>: OAuth 2.1, PKCE, CIMD/DCR, `resource` parameter, egress IPs and mTLS.
- [O4] <https://developers.openai.com/plugins/build/mcp-server>: annotations, output schema, says to use elicitation for missing input, backward compatibility.
- [O5] <https://learn.chatgpt.com/docs/enterprise/apps-and-connectors>: workspace dynamic tools and new-tool policy.
- [O6] <https://github.com/openai/mcp-extensions/blob/main/docs/spec.md>: OpenAI form elicitation, MRTR, legacy forms, per-platform extension support.
- [O7] <https://developers.openai.com/plugins/build/chatgpt-ui>: MCP Apps UI resources.

Anthropic
- [C1] <https://claude.com/docs/connectors/building>: transports, auth, tools/prompts/resources, unsupported features, limits.
- [C2] <https://claude.com/docs/connectors/building/authentication>: auth types, DCR/CIMD, PKCE, callback URLs.
- [C3] <https://claude.com/docs/connectors/building/elicitation>: 2026-07-28 forms and links, where shown, limits.
- [C4] <https://code.claude.com/docs/en/mcp>: HTTP, OAuth, `list_changed`, elicitation, hooks, resources, prompts, instructions.
- [C5] <https://claude.com/docs/connectors/interactive> and <https://claude.com/docs/connectors/getting-started>: tool permissions, Manual/Auto.
- [C6] <https://support.claude.com/en/articles/11175166>: custom connectors, cloud-side connection, local config is separate.
- [C7] <https://claude.com/docs/connectors/building/mcp-apps/entry-points>: Refresh tools list.
- [C8] <https://code.claude.com/docs/en/permission-modes>: which prompts survive which modes.
- [C9] <https://claude.com/docs/connectors/building/review-criteria>: required annotations and how they affect confirmation.

Google
- [G1] <https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/mcp-server.md>: CLI transports, OAuth, trust, resources, prompts, instructions.
- [G2] <https://github.com/google-gemini/gemini-cli/blob/main/docs/reference/commands.md>: `/mcp` subcommands.
- [G3] <https://ai.google.dev/gemini-api/docs/interactions/function-calling>: Remote MCP fields and constraints.
- [G4] <https://support.google.com/gemini/answer/17209137>: Gemini app custom apps, eligibility, write confirmation.
- [G5] <https://developers.google.com/connected-apps/mcp>: instructions, annotations, optional UI.
- [G6] <https://developers.google.com/connected-apps/mcp/dev-mode>: Developer Mode, Sync schema, confirmation from annotations.
- [G7] <https://github.com/google-gemini/gemini-cli/blob/main/README.md>: move to Antigravity CLI.

MCP
- [M1] <https://modelcontextprotocol.io/specification/2026-07-28/changelog>: stateless core, MRTR, `subscriptions/listen`.
- [M2] <https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation>: server-initiated form and URL modes.
- [M3] <https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/mrtr>: `input_required`, `requestState` rules.
- [M4] <https://modelcontextprotocol.io/specification/2026-07-28/server/tools>: list changes, caching, annotations trust, structured content.
- [M5] <https://modelcontextprotocol.io/specification/2026-07-28/client/elicitation>: capability, form and URL.
- [M6] <https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization>: authorization.
- [M7] <https://modelcontextprotocol.io/docs/develop/connect-local-servers>: Claude Desktop local servers and approval.
- [M8] <https://modelcontextprotocol.io/specification/2026-07-28/server/discover>: `instructions`.
- [M9] <https://modelcontextprotocol.io/specification/2025-11-25/basic/transports>: GET returns SSE or 405.
- [M10] <https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http>: Streamable HTTP.
- [M11] <https://modelcontextprotocol.io/specification/2026-07-28/server/resources>: resources.
- [M12] <https://modelcontextprotocol.io/specification/2026-07-28/server/prompts>: prompts.

SDK
- [S1] <https://github.com/modelcontextprotocol/typescript-sdk>: v2 stable, v1.x support window.
- [S2] <https://ts.sdk.modelcontextprotocol.io/v2/servers/input-required>: `inputRequired`, state codec, `elicitInput` throws.
- [S3] <https://ts.sdk.modelcontextprotocol.io/v2/serving/legacy-clients>: stateless legacy serving.
- [S4] <https://ts.sdk.modelcontextprotocol.io/v2/migration/support-2026-07-28>: `createMcpHandler`, legacy shim.
- [S5] <https://www.npmjs.com/package/@modelcontextprotocol/server>: versions, engines, dependencies.
