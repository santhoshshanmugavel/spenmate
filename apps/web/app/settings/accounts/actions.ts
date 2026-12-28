"use server";

import { revalidatePath } from "next/cache";
import {
  archiveAccount,
  createAccount,
  listAccounts,
  updateAccount,
  correctAccountBalance,
  updateCreditUsed,
  updateInvestmentMarketValue,
  setCardPaymentSource,
  removeCardPaymentSource,
  listCardPaymentSources,
  createEpfoAccount,
  addEpfoEmployment,
  endEpfoEmployment,
  upsertEpfoContributionProfile,
  recordEpfoContribution,
  correctEpfoBalance,
  importEpfoPassbook,
  confirmEpfoPassbookImport,
  getEpfoAccountOverview,
  listCardStatements,
  getStatementTransactions,
  getUnbilledCardActivity,
  createCreditRelationship,
  createCreditRelationshipWithCards,
  createCreditRelationshipWithNewCards,
  addCardToRelationship,
  removeCardFromRelationship,
  updateCreditRelationship,
  setRelationshipPaymentSource,
  closeCreditRelationship,
  type AuthContext,
  type StatementTransaction,
  type CreditRelationshipInput,
  type NewPhysicalCardInput,
} from "@spencare/domain-application";
import type {
  CreateAccountInput,
  UpdateAccountInput,
  CreateEpfoAccountInput,
  AddEpfoEmploymentInput,
  EndEpfoEmploymentInput,
  UpsertEpfoContributionProfileInput,
  RecordEpfoContributionInput,
  CorrectEpfoBalanceInput,
  ConfirmEpfoPassbookImportInput,
} from "@spencare/validation";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";

/** Every account action resolves AuthContext from the verified session -- never a client-supplied user id (system model §22). */
async function requireAuthContext(): Promise<AuthContext> {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated.");
  return {
    userId: user.id,
    email: user.email ?? "",
    supabase,
    serviceRoleSupabase: createServiceRoleSupabaseClient(),
  };
}

export async function listAccountsAction() {
  const ctx = await requireAuthContext();
  return listAccounts(ctx);
}

export async function createAccountAction(input: CreateAccountInput) {
  const ctx = await requireAuthContext();
  const result = await createAccount.execute(ctx, input);
  if (result.ok) revalidatePath("/settings/accounts");
  return result;
}

export async function updateAccountAction(accountId: string, input: UpdateAccountInput) {
  const ctx = await requireAuthContext();
  const result = await updateAccount.execute(ctx, { accountId, ...input });
  if (result.ok) revalidatePath("/settings/accounts");
  return result;
}

export async function archiveAccountAction(accountId: string) {
  const ctx = await requireAuthContext();
  const result = await archiveAccount.execute(ctx, { accountId });
  if (result.ok) revalidatePath("/settings/accounts");
  return result;
}

export async function correctAccountBalanceAction(accountId: string, balanceMinor: number) {
  const ctx = await requireAuthContext();
  const result = await correctAccountBalance.execute(ctx, { accountId, balanceMinor });
  if (result.ok) revalidatePath("/settings/accounts");
  return result;
}

export async function updateCreditUsedAction(accountId: string, creditUsedMinor: number) {
  const ctx = await requireAuthContext();
  const result = await updateCreditUsed.execute(ctx, { accountId, creditUsedMinor });
  if (result.ok) revalidatePath("/settings/accounts");
  return result;
}

export async function updateInvestmentMarketValueAction(accountId: string, marketValueMinor: number) {
  const ctx = await requireAuthContext();
  const result = await updateInvestmentMarketValue.execute(ctx, { accountId, marketValueMinor });
  if (result.ok) revalidatePath("/settings/accounts");
  return result;
}

export async function listCardPaymentSourcesAction() {
  const ctx = await requireAuthContext();
  return listCardPaymentSources(ctx);
}

export async function setCardPaymentAccountAction(creditCardAccountId: string, paymentAccountId: string) {
  const ctx = await requireAuthContext();
  const result = await setCardPaymentSource.execute(ctx, { creditCardAccountId, paymentAccountId });
  if (result.ok) revalidatePath("/settings/accounts");
  return result;
}

export async function removeCardPaymentAccountAction(creditCardAccountId: string) {
  const ctx = await requireAuthContext();
  const result = await removeCardPaymentSource.execute(ctx, { creditCardAccountId });
  if (result.ok) revalidatePath("/settings/accounts");
  return result;
}

// ============================================================
// EPFO
// ============================================================

export async function createEpfoAccountAction(input: CreateEpfoAccountInput) {
  const ctx = await requireAuthContext();
  const result = await createEpfoAccount.execute(ctx, input);
  if (result.ok) revalidatePath("/settings/accounts");
  return result;
}

export async function getEpfoOverviewAction(accountId: string) {
  const ctx = await requireAuthContext();
  const overview = await getEpfoAccountOverview(ctx, accountId);
  // Serialize bigint fields to strings so this server-action payload
  // remains JSON-safe for the client (bigints don't survive JSON).
  return {
    accountId: overview.accountId,
    lastVerifiedAt: overview.lastVerifiedAt,
    balance: {
      totalMinor: overview.balance.totalMinor.toString(),
      openingBalanceMinor: overview.balance.openingBalanceMinor.toString(),
      employeeEpfMinor: overview.balance.employeeEpfMinor.toString(),
      employerEpfMinor: overview.balance.employerEpfMinor.toString(),
      epsMinor: overview.balance.epsMinor.toString(),
      interestMinor: overview.balance.interestMinor.toString(),
      transferNetMinor: overview.balance.transferNetMinor.toString(),
      withdrawalNetMinor: overview.balance.withdrawalNetMinor.toString(),
      adjustmentsMinor: overview.balance.adjustmentsMinor.toString(),
      entryCount: overview.balance.entryCount,
    },
    entries: overview.entries,
    employments: overview.employments,
    contributionProfiles: overview.contributionProfiles,
    currentPeriod: {
      periodKey: overview.currentPeriod.periodKey,
      summary: {
        periodKey: overview.currentPeriod.summary.periodKey,
        expectedTotalMinor: overview.currentPeriod.summary.expectedTotalMinor.toString(),
        actualTotalMinor: overview.currentPeriod.summary.actualTotalMinor.toString(),
        hasAnyActual: overview.currentPeriod.summary.hasAnyActual,
        anyEvents: overview.currentPeriod.summary.anyEvents,
        byKind: Object.fromEntries(
          Object.entries(overview.currentPeriod.summary.byKind).map(([k, v]) => [k, v ? {
            expectedMinor: v.expectedMinor.toString(),
            actualMinor: v.actualMinor.toString(),
            hasActual: v.hasActual,
            status: v.status,
            differenceMinor: v.differenceMinor.toString(),
          } : v]),
        ) as Record<string, { expectedMinor: string; actualMinor: string; hasActual: boolean; status: string; differenceMinor: string }>,
      },
      events: overview.currentPeriod.events.map((e) => ({
        ...e,
        expectedAmountMinor: e.expectedAmountMinor.toString(),
        differenceMinor: e.differenceMinor.toString(),
        actualAmountMinor: e.actualAmountMinor.toString(),
      })),
    },
  };
}

export async function addEpfoEmploymentAction(input: AddEpfoEmploymentInput) {
  const ctx = await requireAuthContext();
  const result = await addEpfoEmployment.execute(ctx, input);
  if (result.ok) revalidatePath("/settings/accounts");
  return result;
}

export async function endEpfoEmploymentAction(input: EndEpfoEmploymentInput) {
  const ctx = await requireAuthContext();
  const result = await endEpfoEmployment.execute(ctx, input);
  if (result.ok) revalidatePath("/settings/accounts");
  return result;
}

export async function upsertEpfoContributionProfileAction(input: UpsertEpfoContributionProfileInput) {
  const ctx = await requireAuthContext();
  const result = await upsertEpfoContributionProfile.execute(ctx, input);
  if (result.ok) revalidatePath("/settings/accounts");
  return result;
}

export async function recordEpfoContributionAction(input: RecordEpfoContributionInput) {
  const ctx = await requireAuthContext();
  const result = await recordEpfoContribution.execute(ctx, input);
  if (result.ok) revalidatePath("/settings/accounts");
  return result;
}

export async function correctEpfoBalanceAction(input: CorrectEpfoBalanceInput) {
  const ctx = await requireAuthContext();
  const result = await correctEpfoBalance.execute(ctx, input);
  if (result.ok) revalidatePath("/settings/accounts");
  return result;
}

export async function importEpfoPassbookAction(
  accountId: string,
  employmentId: string | null,
  formData: FormData,
) {
  const ctx = await requireAuthContext();
  const file = formData.get("file") as File | null;
  if (!file || file.size === 0) {
    return { ok: false as const, error: { code: "validation_error", message: "Select a passbook PDF file." } };
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const result = await importEpfoPassbook.execute(ctx, {
    accountId,
    employmentId: employmentId ?? undefined,
    fileName: file.name,
    fileSizeBytes: file.size,
    fileBytes: bytes,
  });
  return result;
}

export async function confirmEpfoPassbookImportAction(input: ConfirmEpfoPassbookImportInput) {
  const ctx = await requireAuthContext();
  const result = await confirmEpfoPassbookImport.execute(ctx, input);
  if (result.ok) revalidatePath("/settings/accounts");
  return result;
}

export async function listCardStatementsAction(accountId: string) {
  const ctx = await requireAuthContext();
  return listCardStatements(ctx, accountId);
}

export async function getStatementTransactionsAction(obligationId: string): Promise<StatementTransaction[]> {
  const ctx = await requireAuthContext();
  return getStatementTransactions(ctx, obligationId);
}

export async function getUnbilledCardActivityAction(accountId: string) {
  const ctx = await requireAuthContext();
  const account = (await listAccounts(ctx)).find((row) => row.id === accountId && row.type === "credit_card");
  if (!account) throw new Error("Credit card account not found.");
  const todayIso = new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return getUnbilledCardActivity(ctx, account, todayIso);
}

export async function updateStatementReviewAction(
  draftId: string,
  selections: Array<{ itemId: string; isBilled: boolean }>,
) {
  const ctx = await requireAuthContext();
  const { saveCreditCardStatementReview } = await import("@spencare/domain-application");
  await saveCreditCardStatementReview(ctx, draftId, selections);
  revalidatePath("/settings/accounts");
}

export async function finalizeStatementAction(draftId: string) {
  const ctx = await requireAuthContext();
  const { finalizeCreditCardStatement } = await import("@spencare/domain-application");
  const result = await finalizeCreditCardStatement(ctx, draftId);
  revalidatePath("/settings/accounts");
  return result;
}

export async function createRelationshipAction(
  input: CreditRelationshipInput,
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  try {
    const ctx = await requireAuthContext();
    const rel = await createCreditRelationship(ctx, input);
    revalidatePath("/settings/accounts");
    revalidatePath("/credit-cards");
    return { ok: true, id: rel.id };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Failed to create group." };
  }
}

export async function createRelationshipWithCardsAction(
  input: CreditRelationshipInput & { accountIds: string[] },
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  try {
    const ctx = await requireAuthContext();
    const relationship = await createCreditRelationshipWithCards(ctx, input);
    revalidatePath("/settings/accounts");
    revalidatePath("/credit-cards");
    return { ok: true, id: relationship.id };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to create shared relationship.";
    if (message.includes("cc_relationship_currency_mismatch")) {
      return { ok: false, error: "All selected cards must use the relationship currency." };
    }
    if (message.includes("cc_membership_already_exists")) {
      return { ok: false, error: "A selected card is already in a shared relationship." };
    }
    return { ok: false, error: message };
  }
}

export async function addCardToRelationshipAction(
  relationshipId: string,
  accountId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const ctx = await requireAuthContext();
    await addCardToRelationship(ctx, relationshipId, accountId);
    revalidatePath("/settings/accounts");
    revalidatePath("/credit-cards");
    revalidatePath(`/credit-cards/${accountId}`);
    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (msg.includes("cc_relationship_currency_mismatch")) {
      return { ok: false, error: "This card uses a different currency than the group. Only cards with the same currency can be added." };
    }
    if (msg.includes("cc_membership_already_exists")) {
      return { ok: false, error: "This card is already a member of a shared group." };
    }
    return { ok: false, error: msg || "Failed to add card to group." };
  }
}

export async function removeCardFromRelationshipAction(
  relationshipId: string,
  accountId: string,
  individualLimitMinor: number,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const ctx = await requireAuthContext();
    await removeCardFromRelationship(ctx, relationshipId, accountId, individualLimitMinor);
    revalidatePath("/settings/accounts");
    revalidatePath("/credit-cards");
    revalidatePath(`/credit-cards/${accountId}`);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Failed to remove card from group." };
  }
}

export async function updateRelationshipAction(
  relationshipId: string,
  patch: Partial<CreditRelationshipInput>,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const ctx = await requireAuthContext();
    await updateCreditRelationship(ctx, relationshipId, patch);
    revalidatePath("/settings/accounts");
    revalidatePath("/credit-cards");
    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (msg.includes("cc_relationship_currency_locked")) {
      return { ok: false, error: "Currency cannot be changed while cards are in this group." };
    }
    return { ok: false, error: msg || "Failed to update group." };
  }
}

export async function setRelationshipPaymentSourceAction(
  relationshipId: string,
  accountId: string | null,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const ctx = await requireAuthContext();
    await setRelationshipPaymentSource(ctx, relationshipId, accountId);
    revalidatePath("/settings/accounts");
    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (msg.includes("cc_relationship_currency_mismatch")) {
      return { ok: false, error: "The payment source must use the group's currency." };
    }
    if (msg.includes("payment_source_type_not_eligible")) {
      return { ok: false, error: "Choose a bank or cash account as the payment source." };
    }
    if (msg.includes("relationship_closed")) {
      return { ok: false, error: "This group is closed." };
    }
    return { ok: false, error: msg || "Failed to update payment source." };
  }
}

export async function closeRelationshipAction(
  relationshipId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const ctx = await requireAuthContext();
    await closeCreditRelationship(ctx, relationshipId);
    revalidatePath("/settings/accounts");
    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (msg.includes("relationship_has_members")) {
      return { ok: false, error: "Remove all cards from this group before closing it." };
    }
    return { ok: false, error: msg || "Failed to close group." };
  }
}

export async function createRelationshipWithNewCardsAction(
  input: CreditRelationshipInput & { cards: NewPhysicalCardInput[]; paymentSourceAccountId?: string | null },
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  try {
    const ctx = await requireAuthContext();
    // Validation (outstanding bounds, institution/last4, etc.) is owned by
    // createCreditRelationshipWithNewCards via the shared
    // sharedFacilityCardSchema -- not duplicated here. Error codes below are
    // mapped back to the same user-facing strings this action has always used.
    const relationship = await createCreditRelationshipWithNewCards(ctx, input);
    revalidatePath("/settings/accounts");
    return { ok: true, id: relationship.id };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to create shared facility.";
    if (message.includes("shared_relationship_requires_two_cards")) {
      return { ok: false, error: "Add at least two cards to create a shared facility." };
    }
    if (message.includes("invalid_outstanding")) {
      return { ok: false, error: "Each opening outstanding must be a whole amount from 0 to 9,007,199,254,740,991." };
    }
    if (message.includes("invalid_account_identity")) {
      return { ok: false, error: "Enter a valid institution and 4-digit number ending for every card." };
    }
    // Defense-in-depth: the TS-layer schema normally rejects these first, but
    // the create_cc_relationship_with_new_cards RPC also raises these two
    // codes directly, so a caller that bypasses the TS validation still gets
    // a friendly message instead of a raw Postgres error.
    if (message.includes("invalid_card_institution") || message.includes("invalid_card_last4")) {
      return { ok: false, error: "Enter a valid institution and 4-digit number ending for every card." };
    }
    return { ok: false, error: message };
  }
}
