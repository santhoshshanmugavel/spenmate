import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { confirmCommand, createMcpSession, revokeMcpSession, type AuthContext, type McpScope } from "@spencare/domain-application";
import { resolveMcpAuthContextFromToken } from "../src/auth.js";
import { createSpenmateMcpServer } from "../src/server.js";

/**
 * Real MCP client <-> real server <-> real database. The URL must be a local,
 * disposable Supabase: these tests create users and write records.
 */
export const env = {
  url: process.env.SPENMATE_IT_API_URL ?? "",
  anonKey: process.env.SPENMATE_IT_ANON_KEY ?? "",
  serviceKey: process.env.SPENMATE_IT_SERVICE_ROLE_KEY ?? "",
};

const unquote = (value: string) => value.replace(/^"|"$/g, "");
env.url = unquote(env.url);
env.anonKey = unquote(env.anonKey);
env.serviceKey = unquote(env.serviceKey);

if (!/^https?:\/\/(127\.0\.0\.1|localhost):/.test(env.url)) {
  throw new Error("Integration tests need SPENMATE_IT_API_URL pointing at a local Supabase.");
}

const options = { auth: { persistSession: false, autoRefreshToken: false } };
export const admin: SupabaseClient = createClient(env.url, env.serviceKey, options);

export interface TestUser {
  userId: string;
  /** The user's own web session: what the approval page runs with. */
  web: AuthContext;
}

export async function createTestUser(): Promise<TestUser> {
  const email = `mcp-it-${randomUUID()}@example.test`;
  const password = `Aa1-${randomUUID()}`;
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error) throw created.error;
  const userId = created.data.user.id;
  const client = createClient(env.url, env.anonKey, options);
  const signIn = await client.auth.signInWithPassword({ email, password });
  if (signIn.error) throw signIn.error;
  const profile = await admin.from("profiles").upsert({ user_id: userId, privacy_mode_enabled: false }, { onConflict: "user_id" });
  if (profile.error) throw profile.error;
  return { userId, web: { userId, email, supabase: client as never, serviceRoleSupabase: admin as never } };
}

export interface ElicitationScript {
  /** What the "user" does with the next prompt. */
  answer: (message: string) => { action: "accept" | "decline" | "cancel"; content?: Record<string, boolean> };
}

export interface ToolReply {
  isError: boolean;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data: any;
}

export interface McpConnection {
  client: Client;
  sessionId: string;
  token: string;
  call: (name: string, args?: Record<string, unknown>) => Promise<ToolReply>;
  /** Propose and fail loudly if the server refused. Returns the confirmation id. */
  propose: (name: string, args: Record<string, unknown>) => Promise<string>;
}

export async function connect(
  user: TestUser,
  {
    scopes = ["read", "write"] as McpScope[],
    elicitation,
  }: { scopes?: McpScope[]; elicitation?: ElicitationScript } = {},
): Promise<McpConnection> {
  const { token, session } = await createMcpSession(user.web, { clientName: "integration-test", scopes });
  const ctx = await resolveMcpAuthContextFromToken(token, { url: env.url, serviceRoleKey: env.serviceKey });
  const server = createSpenmateMcpServer(ctx);
  // Only advertise elicitation capability when the test provides an elicitation script —
  // matching the real-world split between stdio clients (which may declare elicitation)
  // and the stateless remote transport (which can't hold a connection open for elicitation).
  const client = new Client({ name: "it-client", version: "1.0.0" }, { capabilities: elicitation ? { elicitation: { form: {} } } : {} });
  if (elicitation) {
    client.setRequestHandler(ElicitRequestSchema, async (request) => elicitation.answer(request.params.message));
  }
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);

  const call = async (name: string, args: Record<string, unknown> = {}): Promise<ToolReply> => {
    const reply = await client.callTool({ name, arguments: args });
    const text = (reply.content as { type: string; text: string }[])[0]?.text ?? "null";
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return { isError: reply.isError === true, data };
  };
  const propose = async (name: string, args: Record<string, unknown>) => {
    const reply = await call(name, args);
    if (reply.isError || !reply.data?.confirmationId) throw new Error(`${name} did not propose: ${JSON.stringify(reply.data)}`);
    return reply.data.confirmationId as string;
  };
  return { client, sessionId: session.id, token, call, propose };
}

/** The signed-in user pressing Confirm on the approval page. */
export function approveInWeb(user: TestUser, confirmationId: string) {
  return confirmCommand(user.web, confirmationId, "spensa");
}

export async function approveOrThrow(user: TestUser, confirmationId: string) {
  const result = await approveInWeb(user, confirmationId);
  if (!result.ok) throw new Error(`approval failed: ${result.error.code} ${result.error.message}`);
  return result.result;
}

export function revoke(user: TestUser, sessionId: string) {
  return revokeMcpSession(user.web, sessionId);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function rows(table: string, filter: Record<string, unknown>): Promise<any[]> {
  let query = admin.from(table).select("*");
  for (const [column, value] of Object.entries(filter)) query = query.eq(column, value as never);
  const { data, error } = await query;
  if (error) throw error;
  return data ?? [];
}
