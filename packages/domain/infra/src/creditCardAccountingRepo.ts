import type { TypedSupabaseClient } from "./supabaseClients.js";

export interface CreditCardAccountingRow {
  account_id: string;
  credit_used_signed_minor: number;
  credit_limit_minor: number;
  cash_advance_pool_minor: number;
  card_debt_minor: number;
  issuer_credit_balance_minor: number;
  available_credit_minor: number;
  utilization_percent: number;
}

export async function getCreditCardAccounting(
  client: TypedSupabaseClient,
  userId: string,
  accountId: string,
): Promise<CreditCardAccountingRow | null> {
  const { data, error } = await client.rpc("get_credit_card_accounting", {
    p_user_id: userId,
    p_account_id: accountId,
  });
  if (error) throw error;
  const row = Array.isArray(data) ? data[0] : data;
  return (row as CreditCardAccountingRow | null) ?? null;
}
