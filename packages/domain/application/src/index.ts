export type { AuthContext, Command, Result, DomainError } from "./types.js";
export { ok, err } from "./types.js";
export { appBaseUrl } from "./appUrl.js";

export { updateProfile, updatePrivacyMode } from "./commands/updateProfile.js";
export { grantSpensaAiConsent, revokeSpensaAiConsent } from "./commands/spensaAiConsent.js";
export { updateAvatar, removeAvatar, type UpdateAvatarInput, type UpdateAvatarOutput } from "./commands/updateAvatar.js";
export {
  startTotpEnrollment,
  confirmTotpEnrollment,
  verifyTwoFactorChallenge,
  type StartTotpEnrollmentOutput,
  type ConfirmTotpEnrollmentOutput,
  type VerifyTwoFactorInput,
  type VerifyTwoFactorOutput,
} from "./commands/enrollTwoFactor.js";
export {
  disableTwoFactor,
  regenerateBackupCodes,
  type RegenerateBackupCodesOutput,
} from "./commands/disableTwoFactor.js";
export {
  saveOnboardingStep,
  completeOnboarding,
  getOnboardingStatusQuery,
  type OnboardingStatusOutput,
} from "./commands/onboarding.js";

export {
  createAccount,
  updateAccount,
  archiveAccount,
  correctAccountBalance,
  updateCreditUsed,
  updateInvestmentMarketValue,
  type UpdateAccountCommandInput,
  type ArchiveAccountInput,
  type CorrectAccountBalanceCommandInput,
  type UpdateCreditUsedCommandInput,
  type UpdateInvestmentMarketValueCommandInput,
} from "./commands/accounts.js";

export {
  createEpfoAccount,
  addEpfoEmployment,
  endEpfoEmployment,
  upsertEpfoContributionProfile,
  recordEpfoContribution,
  correctEpfoBalance,
  importEpfoPassbook,
  confirmEpfoPassbookImport,
  type ImportEpfoPassbookCommandInput,
  type ImportEpfoPassbookResult,
} from "./commands/epfo.js";

export {
  getEpfoAccountOverview,
  componentKnowledgeFromEntries,
  type EpfoAccountOverview,
  type EpfoComponentKnowledge,
} from "./queries/epfo.js";

export {
  createTransaction,
  createItemizedTransaction,
  transfer,
  updateTransaction,
  updateItemizedTransaction,
} from "./commands/transactions.js";

export {
  updateTransactionPatch,
  updateItemizedTransactionPatch,
  type UpdateTransactionPatchCommandInput,
  type UpdateItemizedTransactionPatchCommandInput,
} from "./commands/transactionPatch.js";

export {
  recordItemRefund,
  deleteTransaction,
  type TransferCommandInput,
  type UpdateTransactionCommandInput,
  type UpdateItemizedTransactionCommandInput,
  type RecordItemRefundCommandInput,
  type DeleteTransactionInput,
} from "./commands/transactions.js";

export {
  recordRefund,
  updateRefund,
  deleteRefund,
  transitionRefund,
  reverseRefund,
  type UpdateRefundCommandInput,
  type DeleteRefundInput,
} from "./commands/refunds.js";

export {
  createRefund as createRefundEvent,
  updateRefundAndRecalculate,
  deleteRefundAndRecalculate,
  reverseRefund as reverseRefundEvent,
  listRefundsForTransaction,
  countActiveRefundMoneyEventsForTransaction,
  type CreateRefundResult,
  type ListRefundsForTransactionResult,
} from "./services/refundService.js";

export {
  createBudget,
  updateBudget,
  deleteBudget,
  deleteBudgetAndUpcoming,
  type UpdateBudgetCommandInput,
  type DeleteBudgetInput,
} from "./commands/budgets.js";

export {
  createCategory,
  updateCategory,
  deleteCategory,
  type UpdateCategoryInput,
  type DeleteCategoryInput,
} from "./commands/categories.js";

export {
  createGoal,
  updateGoal,
  archiveGoal,
  restoreGoal,
  completeGoal,
  deleteGoal,
  addContribution,
  withdrawContribution,
  type UpdateGoalCommandInput,
  type ArchiveGoalInput,
  type DeleteGoalInput,
} from "./commands/goals.js";
export {
  updateGoalImage,
  removeGoalImage,
  type UpdateGoalImageInput,
  type UpdateGoalImageOutput,
  type RemoveGoalImageInput,
} from "./commands/goalImage.js";
export {
  updatePlanImage,
  removePlanImage,
  type UpdatePlanImageInput,
  type UpdatePlanImageOutput,
  type RemovePlanImageInput,
} from "./commands/planImage.js";
export { getPlanImageSignedUrl } from "@spencare/domain-infra";

export {
  createGoalContributionPlan,
  updateGoalContributionPlan,
  pauseGoalContributionPlan,
  resumeGoalContributionPlan,
  advanceGoalContributionPlan,
  deleteGoalContributionPlan,
  type UpdateGoalContributionPlanCommandInput,
  type PlanIdInput,
  type AdvanceGoalContributionPlanInput,
} from "./commands/goalContributionPlans.js";

export {
  registerOAuthClient,
  createAuthorizationCode,
  exchangeAuthorizationCode,
  type RegisterOAuthClientInput,
  type RegisterOAuthClientOutput,
  type CreateAuthorizationCodeInput,
  type CreateAuthorizationCodeOutput,
  type ExchangeAuthorizationCodeInput,
  type ExchangeAuthorizationCodeOutput,
} from "./commands/oauth.js";
export { getOAuthClientPublicInfo, type OAuthClientPublicInfo } from "./queries/oauth.js";

export {
  createBill,
  updateBill,
  deleteBill,
  restoreBill,
  markPaid,
  undoPaid,
  matchTransaction,
  type UpdateBillCommandInput,
  type DeleteBillInput,
  type RestoreBillInput,
} from "./commands/bills.js";

export {
  proposeBulkTransactions,
  previewBulkTransactions,
  getBulkTransactionStatus,
  listPendingActions,
  getPendingAction,
  cancelBulkTransactionProposal,
  updateBulkTransactionProposal,
  type ProposeBulkTransactionsResult,
  type PreviewBulkTransactionsResult,
  type BulkTransactionStatusResult,
  type PendingActionsResult,
  type PendingActionResult,
} from "./commands/bulkImport.js";
export {
  createImportBatch,
  updateStagedTransaction,
  confirmImport,
  cancelImport,
  type CreateImportBatchCommandInput,
  type ConfirmImportOutput,
} from "./commands/imports.js";
export {
  extractText,
  parseTransactions,
  normalizeTransactions,
  identifyAccount,
  scoreRowConfidence,
  detectDuplicates,
  type ParsedStatement,
  type NormalizedTransaction,
} from "./commands/statementProcessing.js";
export { getImportBatch, listStagedTransactions } from "./queries/imports.js";

export { getProfile, getPrivacyModeEnabled } from "./queries/getProfile.js";
export { getProfileForDisplay, type ProfileForDisplay } from "./queries/getProfileForDisplay.js";
export { getSecurityStatus } from "./queries/getSecurityStatus.js";
export {
  listAccounts,
  getAccount,
  getAccountBalance,
  ensureCreditCardAccounting,
  requireCreditCardAccounting,
  getCreditCardStatementSummary,
  computeStatementBalanceForPeriod,
  type AccountBalance,
  type CreditCardStatementSummary,
} from "./queries/accounts.js";
export {
  listTransactions,
  getTransaction,
  getTransactionItems,
  listTransactionItemSummaries,
  type TransactionItemDetail,
  type TransactionItemMetadata,
  type TransactionEditAmountSnapshot,
  type TransactionItemSummary,
  getTransactionItemMetadata,
  getTransactionEditAmountSnapshot,
  listCategories,
  searchTransactions,
  searchTransactionsForPlanAttachment,
  type SearchTransactionsOptions,
  type SearchTransactionsResult,
  type SearchTransactionsForPlanOptions,
  type SearchTransactionsForPlanResult,
} from "./queries/transactions.js";
export { listGmailDerivedTransactionIds } from "./queries/gmailDerivedTransactions.js";
export { getGmailCandidateById, listGmailCandidatesByStatus } from "./queries/gmailCandidates.js";
export {
  listBudgets,
  getBudget,
  calculateBudgetSpent,
  calculateBudgetRemaining,
  calculateBudgetStatus,
  listBudgetsWithUsage,
  type BudgetWithUsage,
} from "./queries/budgets.js";
export {
  currentBudgetPeriodStart,
  getBudgetRecommendations,
  redactBudgetRecommendations,
  type BudgetRecommendation,
  type AiBudgetRecommendationSummary,
} from "./queries/budgetRecommendations.js";
export { getSafeToSpend } from "./queries/safeToSpend.js";
export {
  captureExpenseSmartSave,
  recaptureExpenseSmartSave,
  parseSmartSaveConfig,
  processFailedCaptureRetries,
  processClaimedOutboxJob,
  releaseSmartSavings,
} from "./commands/smartSave.js";
export {
  getSmartSaveOverview,
  getSmartSaveActivity,
  type SmartSaveOverview,
  type SmartSaveCurrencyView,
  type SmartSaveActivityFilter,
  type SmartSaveActivityRow,
} from "./queries/smartSave.js";
export {
  claimCaptureRetries,
  type ClaimedOutboxJob,
} from "@spencare/domain-infra";
export { getNetWorth } from "./queries/netWorth.js";
export {
  listGoals,
  getGoal,
  calculateProgress,
  listContributions,
  resolveGoalImageUrl,
  resolveGoalImageUrls,
} from "./queries/goals.js";
export { getGoalContributionPlan, getGoalContributionPlanById, listGoalContributionPlans } from "./queries/goalContributionPlans.js";
export {
  getUpcomingProjection,
  type UpcomingProjection,
  type UpcomingEvent,
  type UpcomingEventKind,
} from "./queries/upcomingProjection.js";
export { getBill, listBillPredictions } from "./queries/bills.js";
export {
  getCashFlowOverview,
  getCashFlowByCategory,
  compareCashFlowPeriods,
  getCashFlowTrend,
  getRecentTransactions,
  getUpcomingBills,
  type CashFlowPeriod,
  type CashFlowPeriodComparison,
  type CashFlowTrendPoint,
  type GetRecentTransactionsOptions,
} from "./queries/cashFlow.js";
export type {
  AccountRow,
  TransactionRow,
  CategoryRow,
  TransferResult,
  BudgetRow,
  GoalRow,
  GoalContributionPlanRow,
  ListGoalsOptions,
  BillDefinitionRow,
  BillPredictionRow,
  BillPredictionWithDefinition,
  ListBillPredictionsOptions,
  ImportBatchRow,
  ImportSourceType,
  ImportStatus,
  StagedTransactionRow,
  McpStagedTransactionRow,
  FinancialPlanRow,
  PlanItemRow,
  ListFinancialPlansOptions,
} from "@spencare/domain-infra";
export type { BudgetStatus, BudgetUsage, GoalProgress } from "@spencare/domain-core";
export { BUDGET_STATUS_THRESHOLDS } from "@spencare/domain-core";
export type { SafeToSpendState, SafeToSpendContext, SafeToSpendResult } from "@spencare/domain-core";
export type { StagedTransactionType, ImportSummary, DuplicateSignal } from "@spencare/domain-core";
export { LOW_CONFIDENCE_THRESHOLD } from "@spencare/domain-core";
export {
  predictNextOccurrence,
  detectRecurring,
  type RecurrenceInterval,
  type RecurringSignalInput,
  type RecurringCandidate,
} from "@spencare/domain-core";
export {
  type CashFlowTotals,
  type CashFlowBreakdownMode,
  type CategorySlice,
  type PeriodComparison,
} from "@spencare/domain-core";

export { getDashboardSummary, type DashboardSummary, type DashboardCreditMetrics, type DashboardCreditCardMetric } from "./queries/dashboard.js";

// Phase 18 (MCP Integration) relocation: the canonical propose/confirm
// confirmation cascade now lives here, not in packages/ai, so both Spensa
// and apps/mcp-server can share the one real implementation without
// apps/mcp-server needing to depend on packages/ai (which it is
// architecturally forbidden to do -- mcp-architecture.md §1).
export {
  proposeCommand,
  proposeRecommendedBudgetCommand,
  confirmCommand,
  confirmMcpPendingCommand,
  cancelPendingCommand,
  cancelMcpPendingCommand,
  getProposal,
  describeAmountForProvider,
  type ProposalResult,
  type ProposalPreviewField,
  type BudgetRecommendationProposalSource,
  type ConfirmResult,
  type ConfirmError,
} from "./commands/confirmation.js";
export type { ConfirmationSource } from "@spencare/domain-infra";

// The credit-safe account-to-AI-summary mapping, likewise relocated here
// so MCP's getAccounts tool and Spensa's context/tools use the identical
// mapping -- never a second, potentially-diverging implementation.
export { toAiAccountSummaryInput, toAiAccountSummariesForContext } from "./mappers/aiAccountSummary.js";

// MCP session lifecycle + the one path to an MCP AuthContext (Phase 18).
export {
  createMcpSession,
  listMcpSessions,
  revokeMcpSession,
  resolveMcpAuthContext,
  hasMcpScope,
  type CreateMcpSessionInput,
  type CreateMcpSessionOutput,
  type McpAuthContext,
  type McpAuthResult,
  type McpAuthFailureReason,
} from "./commands/mcpSessions.js";
export type { McpScope, McpSessionStatus } from "@spencare/domain-infra";
export { logMcpScopeDenial } from "./commands/mcpAudit.js";

// The narrow, provider-boundary redaction primitives (Phase 16, domain-core
// `ai.ts`) re-exported here so apps/mcp-server -- an external boundary
// exactly like Spensa's provider connection -- can apply the identical
// Privacy-Mode-safe representation to its own tool outputs, without
// needing to depend on @spencare/domain-core directly (which it
// architecturally could, since domain-core sits below domain-application,
// but re-exporting keeps "one place every AI-adjacent surface imports
// from" consistent with how toAiAccountSummaryInput/describeAmountForProvider
// are already re-exported here).
export {
  redactFinancialSnapshot,
  redactBudgetSummaries,
  redactGoalSummaries,
  redactBillSummaries,
  redactCashFlowSummary,
  calculateCreditUtilization,
  type PrivateAmount,
  type MaybePrivateAmount,
  type MaybePrivateRatio,
  type AiAccountSummaryInput,
  type AiAccountSummaryRedacted,
  type AiFinancialSnapshotInput,
  type AiFinancialSnapshotRedacted,
  type AiBudgetSummaryInput,
  type AiBudgetSummaryRedacted,
  type AiGoalSummaryInput,
  type AiGoalSummaryRedacted,
  type AiBillSummaryInput,
  type AiBillSummaryRedacted,
  type AiCashFlowSummaryInput,
  type AiCashFlowSummaryRedacted,
} from "@spencare/domain-core";

// Re-exported so apps/mcp-server (forbidden from importing
// packages/domain/infra or @supabase/supabase-js directly -- see
// mcp-architecture.md §6, testing-architecture.md §5, and this repo's own
// .dependency-cruiser.cjs "no-mcp-direct-database"/"no-mcp-direct-infra"
// rules) can still construct the one client it legitimately needs
// (Phase 18 locked decision #1's service-role AuthContext), the same way
// apps/web's own lib/supabase/service.ts already does.
export { createServiceRoleClient, type TypedSupabaseClient } from "@spencare/domain-infra";


export { exportUserData, type ExportBundle } from "./commands/exportData.js";
export { calculateNextOccurrence, FREQUENCY_LABELS, type GoalContributionFrequency } from "@spencare/domain-core";
export { deleteAccount, type DeleteAccountInput } from "./commands/deleteAccount.js";
export { checkRateLimit, RATE_LIMITS } from "./commands/rateLimit.js";

// Notification platform
export {
  markNotificationRead,
  markAllNotificationsRead,
  saveNotificationPreference,
  disconnectNotificationChannel,
  generateTelegramLinkToken,
} from "./commands/notifications.js";
export {
  listNotificationsQuery,
  getUnreadCountQuery,
  listChannelConnectionsQuery,
  getChannelConnectionQuery,
  listNotificationPreferencesQuery,
  type ListNotificationsOptions,
} from "./queries/notifications.js";
export {
  setCardPaymentSource,
  removeCardPaymentSource,
  listCardPaymentSources,
  type SetCardPaymentSourceInput,
  type RemoveCardPaymentSourceInput,
} from "./commands/creditCardPaymentSources.js";
export {
  composeNotificationMessage,
  type NotificationMessage,
  type NotificationEventType,
} from "./notifications/messageComposer.js";
export type {
  NotificationRow,
  NotificationDeliveryRow,
  CreateNotificationInput,
  NotificationSeverity,
  NotificationCategory,
  NotificationChannel,
  DeliveryStatus,
  ChannelConnectionRow,
  TelegramMetadata,
  SlackMetadata,
  NotificationPreferenceRow,
  UpsertPreferenceInput,
} from "@spencare/domain-infra";
export type {
  CreditCardPaymentSourceRow,
  CardPaymentReserveState,
  CardReserveDetail,
} from "@spencare/domain-infra";
export {
  listCommitments,
  listUpcoming,
  addCommitment,
  editCommitment,
  removeCommitment,
  payOccurrence,
  markOccurrencePaidManually,
  skipCommitmentOccurrence,
  reserveForOccurrence,
  pauseCommitment,
  resumeCommitment,
  getPlannedCommitmentById,
  getCommitmentOccurrence,
  advanceCommitmentOccurrence,
  payCommitmentOccurrenceAtomic,
  type PlannedCommitmentRow,
  type PlannedCommitmentOccurrenceRow,
  type PlannedCommitmentOccurrenceWithCommitment,
  type CreatePlannedCommitmentPatch,
  type UpdatePlannedCommitmentPatch,
} from "./queries/plannedCommitments.js";
export type {
  CommitmentStatus,
  CommitmentTenureType,
  CommitmentOccurrenceStatus,
} from "@spencare/domain-infra";
export {
  createFinancialPlan,
  createPlanItem,
  setPlanBudget,
  transitionPlanStatus,
  transitionPlanItemStatus,
  attachTransactionToPlan,
  detachTransactionFromPlan,
  moveTransactionBetweenPlans,

  type CreateFinancialPlanInput,
  type CreatePlanItemInput,
  type PlanBudgetChangeKind,
  type SetPlanBudgetInput,
  type SetPlanBudgetOutput,
  type TransitionPlanStatusInput,
  type TransitionPlanItemStatusInput,
  type PlanTransactionAssociationInput,
  type PlanTransactionAssociationChange,
} from "./commands/financialPlans.js";
export { summarizePlan, type PlanSummaryInput, type PlanCalculationResult } from "./queries/financialPlans.js";

// Gate 3 — repo-backed Plans commands/queries (docs/phase-40/
// plans-gate3-application-layer.md). Distinct names from the pure block
// above by design (see commands/plans.ts's header comment) — no collision.
export {
  createPlan,
  updatePlan,
  updatePlanBudget,
  updatePlanStatus,
  archivePlan,
  reopenPlan,
  deletePlan,
  addPlanItem,
  updatePlanItem,
  updatePlanItemStatus,
  setTransactionPlan,
  type UpdatePlanCommandInput,
  type SetPlanBudgetCommandInput,
  type UpdatePlanStatusCommandInput,
  type FinancialPlanIdInput,
  type AddPlanItemCommandInput,
  type UpdatePlanItemCommandInput,
  type UpdatePlanItemStatusCommandInput,
  type SetTransactionPlanCommandInput,
} from "./commands/plans.js";
export {
  listPlans,
  getPlan,
  getPlanDetail,
  listPlansWithSummaries,
  resolvePlanImageUrls,
  calculatePlanCategoryBreakdown,
  type PlanDetail,
  type PlanWithSummary,
  type PlanCategoryBreakdownEntry,
} from "./queries/plans.js";

export {
  resolveMerchant,
  resolveMerchantBatch,
  searchMerchants,
  getMerchant,
  createMerchant,
  updateMerchant,
  confirmMerchantForTransaction,
  getMerchantLogoUrl,
  inferDomainFromRawText,
  type ResolveMerchantInput,
  type MerchantResolution,
} from "./services/merchantResolver.js";
export {
  type MerchantRow,
  type MerchantEntityType,
  type MerchantVerificationStatus,
  type MerchantIdentitySource,
  type MerchantAssetRow,
  type CreateMerchantInput,
  type UpdateMerchantPatch,
} from "@spencare/domain-infra";

export { buildForecastInput } from "./queries/forecasting.js";
export { captureScenarioBaseline } from "./queries/scenario.js";

export {
  EXCLUDED_TRANSACTION_TYPES,
  filterToExternalTransactions,
  sumByPeriod,
  sumByCategory,
  sumByMerchant,
  countTransactions,
  type TransactionTypeForAggregation,
  type TransactionForAggregation,
  projectDeterministicBalances,
  type KnownFutureEvent,
  type ForecastInput,
  type ForecastedBalance,
  type ForecastResult,
  evaluateScenario,
  type ScenarioBaseline,
  type ScenarioInput,
  type ScenarioResult,
} from "@spencare/domain-core";

export {
  upsertCreditCardObligation,
  getCreditCardObligation,
  getActiveObligationForAccount,
  applyPaymentToObligation,
  reversePaymentAllocation,
  reconcilePaymentAllocations,
  matchCreditCardPayment,
  getCreditCardBillingStatus,
  forceMarkCreditCardObligationPaid,
  allocateCcTransfer,
  paySpecificObligation,
  markObligationPaidExternally,
  setObligationMinimumAmountDue,
  listCardStatements,
  batchListCardStatements,
  getStatementTransactions,
  getUnbilledCardActivity,
  materializeCreditCardStatements,
  listCreditCardStatementDrafts,
  saveCreditCardStatementReview,
  finalizeCreditCardStatement,
  type CreditCardObligation,
  type ObligationStatus,
  type PaymentMatchResult,
  type CreditCardBillingStatus,
  type StatementTransaction,
  type UnbilledCardActivity,
  type CreditCardStatementDraft,
  type CreditCardStatementDraftItem,
  type PaymentLinkInconsistency,
} from "./services/creditCardPayment.js";

export {
  createCreditRelationship,
  createCreditRelationshipWithCards,
  createCreditRelationshipWithNewCards,
  updateCreditRelationship,
  listCreditRelationships,
  getRelationshipForAccount,
  addCardToRelationship,
  removeCardFromRelationship,
  listRelationshipMembers,
  getCreditRelationshipAccounting,
  setRelationshipPaymentSource,
  closeCreditRelationship,
  type CreditRelationship,
  type CreditRelationshipInput,
  type CreditRelationshipAccounting,
  type NewPhysicalCardInput,
  type CreateRelationshipWithNewCardsInput,
} from "./commands/creditRelationships.js";

export {
  summarizeCreditLimits,
  utilizationPercent,
  type CreditLimitSummary,
  type LimitBearingAccount,
} from "./queries/creditFacility.js";

export {
  createVehicle,
  updateVehicle,
  deleteVehicle,
  createFuelEntry,
  updateFuelEntry,
  deleteFuelEntry,
  createVehicleExpense,
  deleteVehicleExpense,
  createMaintenanceRecord,
  deleteMaintenanceRecord,
  createVehicleDocument,
  deleteVehicleDocument,
  dismissVehicleReminder,
  type CreateVehicleInput,
  type UpdateVehicleInput,
  type DeleteVehicleInput,
  type CreateFuelEntryInput,
  type UpdateFuelEntryInput,
  type DeleteFuelEntryInput,
  type CreateVehicleExpenseInput,
  type DeleteVehicleExpenseInput,
  type CreateMaintenanceInput,
  type DeleteMaintenanceInput,
  type CreateVehicleDocumentInput,
  type DeleteVehicleDocumentInput,
  type DismissReminderInput,
} from "./commands/vehicles.js";

export {
  listVehicles,
  getVehicle,
  listFuelEntries,
  getFuelEntry,
  listVehicleExpenses,
  listMaintenanceRecords,
  listVehicleDocuments,
  listVehicleReminders,
  getVehicleDashboard,
  getExistingImportGuids,
  type VehicleRow,
  type VehicleFuelEntryRow,
  type VehicleExpenseRow,
  type VehicleMaintenanceRow,
  type VehicleDocumentRow,
  type VehicleReminderRow,
  type VehicleDashboardData,
} from "./queries/vehicles.js";

export {
  updateVehiclePhoto,
  removeVehiclePhoto,
  type UpdateVehiclePhotoInput,
  type UpdateVehiclePhotoOutput,
  type RemoveVehiclePhotoInput,
} from "./commands/vehiclePhoto.js";

export { getVehiclePhotoSignedUrl } from "@spencare/domain-infra";
export { classifyProviderValue, serializeForProvider, PROVIDER_MASK, ALL_ROLES, PROVIDER_FIELD_POLICY, PROVIDER_SENSITIVE_GROUPS } from "@spencare/domain-core";
export { containsSecret, scanSecretText, formatSecretFinding, SECRET_RULES } from "@spencare/domain-core";
export type { FinancialRole, FieldPolicy } from "@spencare/domain-core";

export {
  connectGmail,
  disconnectGmail,
  GMAIL_READONLY_SCOPE,
  hasGmailReadonlyScope,
  parseGrantedGmailScopes,
  type ConnectGmailInput,
  type ConnectGmailOutput,
  type DisconnectGmailOutput,
} from "./commands/gmailConnection.js";

export {
  revokeGmailConnectionAndNotify,
  type RevokeGmailConnectionResult,
} from "./commands/gmailRevoke.js";

export {
  syncGmailMessages,
  getGmailConnectionForSync,
  type SyncGmailResult,
  type SyncGmailOptions,
  type SyncGmailStatus,
  type GmailSyncErrorCode,
  type GmailConnectionWithHistoryId,
} from "./commands/gmailSync.js";
export {
  preserveCursorForDeferredMessages,
  type ScanContinuationInput,
  type ScanContinuationResult,
} from "./commands/gmailScanContinuation.js";
export {
  evaluateGmailSyncCadence,
  GMAIL_SYNC_CADENCE_INTERVAL_MS,
  type GmailSyncCadenceInput,
  type GmailSyncCadenceDecision,
  type GmailSyncCadenceReason,
} from "./policies/gmailSyncCadence.js";
export type { GmailSyncProvider } from "./ports/gmailSyncProvider.js";
export {
  createFakeGmailSyncProvider,
  FakeGmailSyncProvider,
  FAKE_GMAIL_FIXTURE_KEYS,
  FAKE_GMAIL_REFRESH_TOKEN_PREFIX,
  type FakeGmailFixtureKey,
} from "./testing/fakeGmailSyncProvider.js";

export {
  persistGmailCandidate,
  processGmailMessageForCandidates,
  rejectGmailCandidate,
  acceptGmailCandidate,
  mapEventToCandidateType,
  mapEventToDirection,
  isAllowedGmailCandidateTransition,
  type PersistGmailCandidateInput,
  type PersistGmailCandidateResult,
  classifyReferenceMatch,
  type AcceptGmailCandidateInput,
  type AcceptGmailCandidateResult,
  type ReferenceMatchResult,
  type ReferenceMatchStrength,
  acceptGmailCandidateAndPayOccurrence,
  type AcceptGmailCandidateAndPayOccurrenceResult,
  recordIdentifierSeparation,
  type RecordIdentifierSeparationInput,
  type RecordIdentifierSeparationResult,
} from "./commands/gmailCandidates.js";

export {
  getGmailConnection,
  type GmailConnectionStatus,
  type GmailCandidateRow,
  type GmailCandidateIdentifier,
  type GmailCandidateReviewStatus,
  type GmailCandidateDirection,
  type GmailCandidateType,
  type MatchingCandidateSummary,
} from "@spencare/domain-infra";
