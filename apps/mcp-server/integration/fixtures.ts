import { admin, approveOrThrow, rows, type McpConnection, type TestUser } from "./harness.js";

/** Direct seed for a prerequisite, so one broken tool can't fail another tool's test. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function seed(table: string, values: Record<string, unknown>): Promise<any> {
  const { data, error } = await admin.from(table).insert(values).select("*").single();
  if (error) throw new Error(`seed ${table}: ${error.message}`);
  return data;
}

/** Fixtures are created the way a user would: propose over MCP, approve in the web. */
export async function createAccount(user: TestUser, mcp: McpConnection, input: Record<string, unknown>): Promise<string> {
  const id = await mcp.propose("proposeCreateAccount", { currency: "INR", ...input });
  await approveOrThrow(user, id);
  const [account] = await rows("accounts", { user_id: user.userId, name: input.name });
  return account.id as string;
}

export const createBank = (user: TestUser, mcp: McpConnection, name = "Everyday Bank", balanceMinor = 10_000_000) =>
  createAccount(user, mcp, { type: "bank", name, balanceMinor, institution: "HDFC Bank", last4: "1111" });

export const createCard = (user: TestUser, mcp: McpConnection, name = "IDFC First Digital UPI") =>
  createAccount(user, mcp, {
    type: "credit_card",
    name,
    creditLimitMinor: 20_000_000,
    creditUsedMinor: 0,
    institution: "IDFC FIRST Bank",
    last4: "4242",
    cardNetwork: "rupay",
  });

export async function createCategory(user: TestUser, mcp: McpConnection, name: string): Promise<string> {
  const existing = await mcp.call("listCategories");
  const found = (existing.data as { id: string; name: string }[] | undefined)?.find?.((category) => category.name === name);
  if (found) return found.id;
  const id = await mcp.propose("proposeCreateCategory", { name });
  await approveOrThrow(user, id);
  const [category] = await rows("categories", { user_id: user.userId, name });
  return category.id as string;
}
