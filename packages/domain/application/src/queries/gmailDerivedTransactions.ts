import type { AuthContext } from "../types.js";

/**
 * Transaction ids that were created by confirming a Gmail candidate and are
 * still live (not soft-deleted).
 *
 * This is the provenance link Gmail ingestion already records
 * (`gmail_financial_candidates.created_transaction_id`). AI tools and the
 * orchestrator use it to keep Gmail-derived records out of Spensa until a
 * separate, explicit AI-data consent exists -- connecting Gmail or using
 * Spensa is not consent. Deleting the transaction clears the gate because the
 * second query only returns live rows.
 *
 * RLS scopes both reads to the user's own rows; the explicit user filters keep
 * the queries correct if they are ever reached with a service-role client.
 */
export async function listGmailDerivedTransactionIds(ctx: AuthContext): Promise<string[]> {
  const { data: candidates, error: candidateError } = await ctx.supabase
    .from("gmail_financial_candidates")
    .select("created_transaction_id")
    .eq("user_id", ctx.userId)
    .not("created_transaction_id", "is", null);
  if (candidateError) throw candidateError;

  const candidateTransactionIds = (candidates ?? [])
    .map((row) => row.created_transaction_id)
    .filter((id): id is string => typeof id === "string");
  if (candidateTransactionIds.length === 0) return [];

  const { data: liveTransactions, error: transactionError } = await ctx.supabase
    .from("transactions")
    .select("id")
    .eq("user_id", ctx.userId)
    .in("id", candidateTransactionIds)
    .is("deleted_at", null);
  if (transactionError) throw transactionError;

  return (liveTransactions ?? []).map((row) => row.id);
}
