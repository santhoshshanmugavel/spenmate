import type { TypedSupabaseClient } from "@spencare/domain-infra";
import { McpActionError } from "./types.js";

/**
 * Ownership verification for every record id in an MCP payload.
 *
 * MCP requests reach the database with the service-role client, which bypasses
 * row-level security, so a foreign id in a payload would otherwise be accepted.
 * This runs at propose time (and again at execution) and rejects any id that
 * does not belong to the authenticated user. The user id comes only from the
 * MCP session or web session, never from the payload.
 */

/** Payload field name -> owning table. */
export const REFERENCE_TABLES: Record<string, string> = {
  accountId: "accounts",
  accountIds: "accounts",
  fromAccountId: "accounts",
  toAccountId: "accounts",
  fundingAccountId: "accounts",
  paymentAccountId: "accounts",
  paymentSourceAccountId: "accounts",
  reserveAccountId: "accounts",
  cardAccountId: "accounts",
  cardAccountIds: "accounts",
  creditCardAccountId: "accounts",
  expectedDestinationAccountId: "accounts",
  categoryId: "categories",
  parentCategoryId: "categories",
  reassignToCategoryId: "categories",
  goalId: "goals",
  billId: "bill_definitions",
  billDefinitionId: "bill_definitions",
  predictionId: "bill_predictions",
  budgetId: "budgets",
  transactionId: "transactions",
  originalTransactionId: "transactions",
  planId: "financial_plans",
  planItemId: "financial_plan_items",
  commitmentId: "planned_commitments",
  occurrenceId: "planned_commitment_occurrences",
  refundId: "transaction_refunds",
  vehicleId: "vehicles",
  employmentId: "epfo_employments",
  relationshipId: "cc_credit_relationships",
  obligationId: "credit_card_payment_obligations",
  merchantIdentityId: "merchants",
  notificationId: "notifications",
};

/** Tables that also hold shared system rows (`user_id is null`). */
export const SHARED_ROW_TABLES = new Set(["categories", "merchants"]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function collect(value: unknown, refs: Map<string, Set<string>>, extra: Record<string, string>, depth: number): void {
  if (depth > 6 || value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const entry of value) collect(entry, refs, extra, depth + 1);
    return;
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    const table = extra[key] ?? REFERENCE_TABLES[key];
    const ids = Array.isArray(entry) ? entry : [entry];
    if (table && ids.every((id) => typeof id === "string")) {
      for (const id of ids as string[]) {
        const set = refs.get(table) ?? new Set<string>();
        set.add(id);
        refs.set(table, set);
      }
    } else {
      collect(entry, refs, extra, depth + 1);
    }
  }
}

export async function assertOwnedReferences(
  client: TypedSupabaseClient,
  userId: string,
  payload: unknown,
  extra: Record<string, string> = {},
): Promise<void> {
  const refs = new Map<string, Set<string>>();
  collect(payload, refs, extra, 0);
  const notOwned = () => new McpActionError("record_not_found", "A referenced record wasn't found, or belongs to someone else.");

  await Promise.all(
    [...refs.entries()].map(async ([table, ids]) => {
      const wanted = [...ids].map((id) => id.toLowerCase());
      if (wanted.some((id) => !UUID.test(id))) throw notOwned();
      const query = client.from(table as never).select("id, user_id").in("id" as never, wanted as never);
      const { data, error } = await query;
      if (error) throw new McpActionError("ownership_check_failed", "Couldn't verify that record. Try again.");
      const rows = (data ?? []) as unknown as { id: string; user_id: string | null }[];
      const owned = new Set(
        rows
          .filter((row) => row.user_id === userId || (row.user_id === null && SHARED_ROW_TABLES.has(table)))
          .map((row) => row.id.toLowerCase()),
      );
      if (wanted.some((id) => !owned.has(id))) throw notOwned();
    }),
  );
}
