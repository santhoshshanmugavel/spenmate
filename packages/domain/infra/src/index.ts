export type { Database } from "./generated/database.types.js";
export { createServiceRoleClient, type TypedSupabaseClient } from "./supabaseClients.js";
export { encryptSecret, decryptSecret, MissingEncryptionKeyError } from "./crypto.js";
export * from "./profilesRepo.js";
export * from "./securitySettingsRepo.js";
export * from "./avatarStorageRepo.js";
export * from "./accountsRepo.js";
export * from "./transactionsRepo.js";
export * from "./budgetsRepo.js";
export * from "./goalsRepo.js";
export * from "./goalContributionPlansRepo.js";
export * from "./goalImageStorageRepo.js";
export * from "./planImageStorageRepo.js";
export * from "./billsRepo.js";
export * from "./importsRepo.js";
export * from "./importStagedTransactionsRepo.js";
export * from "./importStorageRepo.js";
export * from "./statementParsers/registry.js";
export * from "./aiConversationsRepo.js";
export * from "./aiProviderCredentialsRepo.js";
export * from "./pendingConfirmationsRepo.js";
export * from "./mcpSessionsRepo.js";
export * from "./oauthRepo.js";
export * from "./accountDeletionRepo.js";
export * from "./rateLimitRepo.js";
export * from "./managedAiQuotaRepo.js";
export * from "./notificationsRepo.js";
export * from "./channelConnectionsRepo.js";
export * from "./notificationPreferencesRepo.js";
export * from "./vehiclesRepo.js";
export * from "./vehiclePhotoStorageRepo.js";
export * from "./gmailConnectionsRepo.js";
export * from "./gmailApiClient.js";
export * from "./gmailFinancialCandidatesRepo.js";
export * from "./gmailSyncMessageAttemptsRepo.js";
export * from "./creditCardPaymentSourcesRepo.js";
export * from "./financialPlansRepo.js";
export {
  createPlannedCommitment,
  updatePlannedCommitment,
  deletePlannedCommitment,
  getPlannedCommitment,
  listPlannedCommitments,
  listUpcomingOccurrences,
  getCommitmentReservedTotal,
  markOccurrencePaid,
  markOccurrencePaidNoTransaction,
  skipOccurrence,
  setCommitmentStatus,
  getOccurrence,
  callPayCommitmentOccurrenceAtomic,
  insertPlannedCommitmentOccurrence,
  listLatestPaidOccurrenceDates,
  type CommitmentStatus,
  type CommitmentTenureType,
  type CommitmentOccurrenceStatus,
  type PlannedCommitmentRow,
  type PlannedCommitmentOccurrenceRow,
  type PlannedCommitmentOccurrenceWithCommitment,
  type CreatePlannedCommitmentPatch,
  type UpdatePlannedCommitmentPatch,
} from "./plannedCommitmentsRepo.js";
export {
  listEpfoLedgerEntries,
  type ListEpfoLedgerFilter,
} from "./epfoLedgerRepo.js";

export {
  callCreateEpfoAccount,
  callAddEpfoEmployment,
  callEndEpfoEmployment,
  callUpsertEpfoContributionProfile,
  callRecordEpfoContribution,
  callCorrectEpfoBalance,
  listEpfoEmployments,
  listEpfoContributionProfiles,
  type EpfoEmploymentRow,
  type EpfoContributionProfileRow,
  type CreateEpfoAccountInput,
  type AddEpfoEmploymentInput,
  type UpsertEpfoContributionProfileInput,
  type RecordEpfoContributionInput,
  type CorrectEpfoBalanceInput,
  type ConfirmEpfoPassbookBatchResult,
  callConfirmEpfoPassbookBatch,
} from "./epfoRepo.js";

export * from "./merchantsRepo.js";
export * from "./merchantDisplayRepo.js";
export * from "./merchantAssetsRepo.js";
export * from "./transactionRefundsRepo.js";
export * from "./creditCardAccountingRepo.js";
export { fetchLogoViaApi, fetchLogoWithOutcome, type LogoResult, type LogoFetchOutcome } from "./logoProviderAdapter.js";
export {
  findSmartSaveAllocationByTransaction,
  findReversedSmartSaveAllocationId,
  callReverseSmartSave,
  callReserveCommitmentOccurrence,
  getSmartSaveConfig,
  checkSmartSaveExclusion,
  getSmartSaveConfirmedMinor,
  callCaptureSmartSave,
  logSmartSaveCaptureFailure,
  getPendingCaptureRetries,
  getSmartSaveEvent,
  claimCaptureRetries,
  markOutboxDone,
  markOutboxDeadLetter,
  releaseOutboxClaim,
  type SmartSaveAllocationRow,
  type SmartSaveConfigRow,
  type SmartSaveTierJson,
  type CallCaptureSmartSaveInput,
  type CaptureRetry,
  type SmartSaveEvent,
  type ClaimedOutboxJob,
  type SmartSavePoolRow,
  type SmartSaveAllocationListRow,
  type SmartSaveAllocationStatus,
  type SmartSaveActivityRow,
  getSmartSavePool,
  listSmartSaveConfigs,
  listSmartSaveAllocations,
  listSmartSaveActivity,
  createSmartSaveExclusion,
  removeSmartSaveExclusion,
  listSmartSaveAllocationsByTransactionIds,
  upsertSmartSaveConfig,
  setSmartSaveConfigEnabled,
  callReleaseSmartSave,
  countReversedSmartSaveEvents,
  callRecaptureSmartSave,
  type CallRecaptureSmartSaveInput,
  isAccountSelectedForSmartSave,
  listSmartSaveSelectedAccounts,
  addSmartSaveSelectedAccount,
  removeSmartSaveSelectedAccount,
  type SmartSaveConfigAccountRow,
} from "./smartSaveRepo.js";
