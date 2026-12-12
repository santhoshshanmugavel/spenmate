import type { TypedSupabaseClient } from "./supabaseClients.js";
import type { MerchantRow } from "./merchantsRepo.js";

/** Exact, batched alias lookup. Never fuzzy-match payment descriptions to brands. */
export async function getMerchantsByAliases(
  client: TypedSupabaseClient,
  userId: string,
  normalizedNames: string[],
): Promise<MerchantRow[]> {
  if (!normalizedNames.length) return [];
  const { data, error } = await (client as unknown as {
    from: (table: string) => {
      select: (columns: string) => {
        overlaps: (column: string, values: string[]) => {
          or: (filter: string) => Promise<{ data: MerchantRow[] | null; error: unknown }>;
        };
      };
    };
  }).from("merchants").select("*").overlaps("aliases", normalizedNames)
    .or(`user_id.is.null,user_id.eq.${userId}`);
  if (error) throw error;
  return data ?? [];
}
