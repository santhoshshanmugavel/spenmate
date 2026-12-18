// NOTE: calculateSafeToSpend (api-architecture.md §8) is intentionally NOT
// implemented yet. It is step 8 in the approved implementation order
// (design-decision-gate.md §I), after Accounts (6) and Transactions (7) --
// neither of which are part of this Foundation batch either. Building it
// now would jump ahead of its dependencies. When that phase begins, it
// belongs here in packages/domain/core (pure, zero I/O) per the explicit
// "Safe to Spend" instruction: never in the UI, full test matrix before any
// feature screen depends on it.

export { normalizeMerchantName, extractDomainHint, levenshteinDistance } from "./merchantNormalizer.js";

export {
  Money,
  InvalidMoneyError,
  CurrencyMismatchError,
  type CurrencyCode,
  type MoneyJSON,
} from "./Money.js";

export {
  generateTotpEnrollment,
  verifyTotpCode,
  generateBackupCodes,
  hashBackupCode,
  consumeBackupCode,
  type TotpEnrollment,
} from "./twoFactor.js";

export { sniffImageMimeType, type SniffedImageType } from "./fileSniff.js";

export {
  calculateBudgetRecommendation,
  calculateBudgetUsage,
  lastDayOfMonth,
  addMonthsToPeriodStart,
  BUDGET_STATUS_THRESHOLDS,
  type BudgetStatus,
  type BudgetUsage,
  type BudgetRecommendationCalculation,
  type BudgetRecommendationMonth,
  type BudgetRecommendationMonthInput,
} from "./budgets.js";

export {
  calculateSafeToSpend,
  type SafeToSpendState,
  type SafeToSpendContext,
  type SafeToSpendResult,
} from "./safeToSpend.js";

export {
  calculateSmartSaveContribution,
  calculateConfirmedReservation,
  INR_SMART_SAVE_CONFIG,
  type SmartSaveTier,
  type SmartSaveConfig,
  type SmartSavePool,
  type SmartSaveAllocation,
  type SmartSaveAllocationStatus,
} from "./smartSave.js";

export { calculateGoalProgress, type GoalProgress, calculateGoalPaceStatus, type GoalPaceStatus } from "./goals.js";

export {
  calculateNextOccurrence,
  suggestContributionAmount,
  projectCompletionDate,
  FREQUENCY_LABELS,
  type GoalContributionFrequency,
  type GoalPlanStatus,
  type GoalContributionPlanRow,
} from "./goalContributionPlan.js";

export {
  ACCOUNT_CAPABILITIES,
  ACCOUNT_TYPE_LABELS,
  hasCapability,
  filterByCapability,
  getSpendableMinor,
  isIncludedInNetWorth,
  isIncludedInSafeToSpend,
  type AccountType,
  type AccountCapability,
} from "./accountCapabilities.js";

export { calculateNetWorth, type NetWorthInput, type NetWorthResult } from "./netWorth.js";

export {
  predictNextOccurrence,
  detectRecurring,
  type RecurrenceInterval,
  type RecurringSignalInput,
  type RecurringCandidate,
} from "./bills.js";

export {
  sniffStatementFileType,
  type SniffedStatementFileType,
  LOW_CONFIDENCE_THRESHOLD,
  normalizeStagedAmount,
  directionFromSignedAmount,
  directionFromDebitCredit,
  directionFromMarker,
  normalizeStagedDate,
  scoreConfidence,
  calculateDuplicateSignals,
  calculateImportSummary,
  type StagedTransactionType,
  type ConfidenceInput,
  type DuplicateCandidateInput,
  type ExistingTransactionForMatch,
  type DuplicateSignal,
  type ImportSummaryInput,
  type ImportSummary,
} from "./imports.js";

export { findTransferPairs, type TransferMatchCandidate, type TransferPairMatch } from "./transferMatching.js";

export {
  reportingTransactionType,
  calculateCashFlowTotals,
  calculateCategoryBreakdown,
  comparePeriods,
  type CashFlowTransactionType,
  type CashFlowTransactionInput,
  type CashFlowTotals,
  type CashFlowBreakdownMode,
  type CategorySlice,
  type PeriodComparison,
} from "./cashFlow.js";

export { generateMcpToken, hashMcpToken } from "./mcpToken.js";

export {
  PAYMENT_DAY_LAST_OF_MONTH,
  resolveRecurringDay,
  savingDatesForOccurrence,
  expectedReservedMinor,
  predictCommitmentNextOccurrence,
  projectOccurrenceDates,
  type PaymentFrequency,
} from "./commitments.js";

export {
  monthsPerPaymentInterval,
  allocateMinorAcrossMonths,
  monthIndexInCycle,
  commitmentMonthlyBudgetShareMinor,
  monthsInPeriod,
  commitmentBudgetContributionForPeriodMinor,
  calculateCommitmentAwareSpend,
  isCommitmentCadenceBudgetSmoothed,
  type CommitmentLike,
  type CommitmentAwareSpendingInput,
  type CommitmentAwareSpendingResult,
} from "./commitmentBudgets.js";

export {
  derivePreparationStatus,
  type PreparationStatus,
  type PreparationStatusInput,
  type PreparationStatusKind,
} from "./preparationStatus.js";

export { getTransactionDisplay, type TransactionDisplayFields } from "./transactionDisplay.js";
export {
  // Legacy two-input (statementCloseDay + paymentDueDay) model. Retained
  // for existing tests and historical obligation reconstruction; new
  // callers must use the single-date API below.
  resolvePaymentDueDate,
  isSameMonthCreditCardBillingConfigValid,
  getCreditCardBillingCycleForMonth,
  getCurrentStatementPeriod,
  getMostRecentlyClosedStatementPeriod,
  calculateCreditCardBillingCycle,
  deriveCreditCardPaymentStatus,
  remainingStatementPayableMinor,
  type CreditCardBillingConfig,
  type CreditCardBillingCycle,
  type CreditCardBillingSnapshot,
  type CreditCardPaymentStatus,
  // Single-date (billDueDay) model -- the one every active surface uses.
  calculateCreditCardBillCycle,
  getCurrentBillCycle,
  getMostRecentClosedBillCycle,
  isTransactionInBillCycle,
  billingConfigFromAccount,
  twoDateSnapshotToBillSnapshot,
  deriveCreditCardCardStatus,
  type CreditCardBillConfig,
  type CreditCardBillSnapshot,
  type CreditCardCardStatus,
  type CreditCardCardStatusKind,
  type CreditCardCardStatusTone,
} from "./creditCardBilling.js";

export {
  type Vehicle,
  type VehicleType,
  type VehicleFuelType,
  type VehicleOdometerUnit,
  type VehicleFuelUnit,
  type VehicleStatus,
  type VehicleFuelEntry,
  type FuelEntryFuelType,
  type VehicleExpense,
  type VehicleExpenseCategory,
  type VehicleMaintenanceRecord,
  type MaintenanceCategory,
  type MaintenanceStatus,
  type VehicleDocument,
  type VehicleDocumentType,
  type VehicleDocumentStatus,
  type VehicleReminder,
  type VehicleReminderType,
  type FuelEfficiencyEntry,
  type FuelEfficiencyResult,
  type CostPerKmEntry,
  type CostPerKmResult,
  type VehicleMonthlyCost,
  type MonthlyCostFuelInput,
  type MonthlyCostExpenseInput,
  type FuelioVehicleRow,
  type FuelioLogRow,
  type FuelioParsedCSV,
  calculateFuelEfficiency,
  calculateCostPerKm,
  aggregateMonthlyCosts,
  parseFuelioCSV,
  fuelioFuelTypeCode,
  parseFuelioOdometer,
  parseFuelioFuelMl,
  parseFuelioCurrencyMinor,
  formatOdometer,
  formatFuelLitres,
  parseGenericCSV,
  suggestColumnMapping,
  validateGenericRow,
  hasAmbiguousDates,
  type GenericCsvParseResult,
  type GenericCsvField,
  type GenericCsvColumnMap,
  type ValidatedGenericRow,
  type InvalidGenericRow,
  type GenericRowResult,
} from "./vehicles.js";

export {
  EXCLUDED_TRANSACTION_TYPES,
  filterToExternalTransactions,
  sumByPeriod,
  sumByCategory,
  sumByMerchant,
  countTransactions,
  type TransactionTypeForAggregation,
  type TransactionForAggregation,
} from "./transactionAggregation.js";

export {
  projectDeterministicBalances,
  type KnownFutureEvent,
  type ForecastInput,
  type ForecastedBalance,
  type ForecastResult,
} from "./forecasting.js";

export {
  evaluateScenario,
  type ScenarioBaseline,
  type ScenarioInput,
  type ScenarioResult,
} from "./scenario.js";


export {
  generateAuthorizationCode,
  hashAuthorizationCode,
  generateOAuthClientId,
  verifyPkceChallenge,
  OAUTH_AUTHORIZATION_CODE_TTL_SECONDS,
  OAUTH_ACCESS_TOKEN_TTL_SECONDS,
} from "./oauth.js";

export {
  computeReserveStatus,
  type ReserveStatus,
  type ReserveStatusInput,
  type ReserveStatusResult,
} from "./reserveStatus.js";

export {
  calculatePlanActualSpend,
  calculatePlanPlannedSpend,
  calculatePlanCommittedAmount,
  calculatePlanUpcomingAmount,
  calculatePlanRemainingBudget,
  calculatePlanVariance,
  calculatePlanProgress,
  isPlanOverBudget,
  isValidPlanStatusTransition,
  isValidPlanItemStatusTransition,
  isValidCurrencyCode,
  isValidPlanName,
  isValidPlanDateRange,
  type PlanStatus,
  type PlanItemStatus,
  type FinancialPlan,
  type PlanItem,
  type PlanTransactionType,
  type PlanTransactionInput,
  type PlanCurrencyExclusion,
  type PlanActualSpendResult,
  type PlanPlannedSpendResult,
  type PlanCommittedAmountResult,
  type PlanUpcomingAmountResult,
  type PlanBudgetStatus,
  type PlanVariance,
  type PlanProgress,
} from "./financialPlans.js";

export {
  redactFinancialSnapshot,
  redactBudgetSummaries,
  redactGoalSummaries,
  redactBillSummaries,
  redactCashFlowSummary,
  describeAmountForProvider,
  redactFinancialText,
  calculateCreditUtilization,
  MAX_TOOL_CALL_DEPTH,
  MAX_CONTEXT_MESSAGE_COUNT,
  MAX_MESSAGE_LENGTH_CHARS,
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
} from "./ai.js";

export {
  type EpfoEntryType,
  type EpfoLedgerEntry,
  type EpfoContributionKind,
  type EpfoContributionMode,
  type EpfoContributionFrequency,
  type EpfoContributionProfile,
  type EpfoWithdrawalStatus,
  type EpfoWithdrawalPlan,
  type EpfoBalanceBreakdown,
  type ExpectedContribution,
  type ReconciliationCheck,
  type ExpectedContributionStatus,
  type ExpectedContributionEvent,
  type GenerateExpectedContributionsInput,
  type PeriodContributionSummary,
  type EpfoEmploymentLite,
  EpfoLedgerInconsistency,
  emptyEpfoBalance,
  applyLedgerEntry,
  getEpfoBalance,
  getEpfoBalanceAsMoney,
  materializeExpectedContribution,
  reconcileExpectedToActual,
  generateExpectedContributions,
  summarisePeriodContributions,
  expectedTotalAsMoney,
  type PassbookEntry,
  type ParsedPassbookResult,
  parseEpfoPassbook,
} from "./epfo/index.js";

export {
  deriveTransactionRefundStatus,
  computeRefundSummary,
  validateNewRefund,
  type RefundEvent,
  type RefundEventInput,
  type RefundEventType,
  type RefundEventStatus,
  type RefundDestinationType,
  type RefundSummary,
  type RefundValidationResult,
  type TransactionRefundStatus,
} from "./refunds.js";

// ── Loans domain foundation ─────────────────────────────────────────────────

export {
  ok as loanOk,
  fail as loanFail,
  type Result as LoanResult,
  type LoanDomainError,
  type LoanErrorCode,
  MAX_INTEREST_BPS,
  LOAN_PERIODS_PER_YEAR,
  validateInterestRate,
  validateLoanTerms,
  validateInstallment,
  validateLoan,
  isValidIsoDate,
  basisPointsFromPercent,
  mapLegacyLoanCategory,
  mapLegacyRepaymentFrequency,
  known,
  unknown,
  isKnown,
  isUnknown,
  type FieldValue,
  type KnownValue,
  type UnknownValue,
  type UnknownReason,
  type InterestRate,
  type RateType,
  type LoanCategory,
  type LoanRepaymentFrequency,
  type Provenance,
  type ProvenanceSource,
  type ProvenanceConfidence,
  type ProvenanceMap,
  type LoanProvenanceField,
  type ClosureEvidenceKind,
  type LoanClosureEvidence,
  isReliableClosureEvidence,
  type LoanTerms,
  type Loan,
  type LoanInstallment,
  type LoanLifecycleStatus,
  type InstallmentStatus,
} from "./loanTypes.js";

export {
  transitionLoan,
  canTransitionLoan,
  mapLegacyLoanStatus,
  deriveInstallmentStatus,
  transitionInstallment,
  installmentOutstanding,
  type LoanLifecycleEvent,
  type LoanTransitionContext,
  type InstallmentEvent,
  type InstallmentStateContext,
} from "./loanLifecycle.js";

export {
  allocateRepayment,
  allocationKnownTotal,
  allocationRemainder,
  principalAllocated,
  expenseAllocated,
  isAllocationFullyAccounted,
  validateAllocation,
  validateRepayment,
  repaymentFingerprint,
  canReverse,
  linkReversal,
  type AllocationComponent,
  type AllocationLine,
  type RepaymentAllocation,
  type RepaymentKind,
  type LoanRepayment,
} from "./loanRepayment.js";

export {
  amortizeLoan,
  addLoanPeriods,
  installmentDueDate,
  type AmortizationInput,
  type AmortizationInstallment,
  type AmortizationResult,
} from "./loanAmortization.js";

export {
  calculateRepaymentCapacity,
  type RepaymentCapacityInput,
  type RepaymentCapacityResult,
  type CapacityBindingConstraint,
} from "./loanCapacity.js";

export {
  simulatePayoff,
  comparePayoffStrategies,
  simulateExtraRepayment,
  generateDebtFreePlan,
  type DebtInput,
  type PayoffStrategy,
  type PayoffSimulationInput,
  type DebtPayoffEntry,
  type PayoffSimulationResult,
  type PayoffComparison,
  type ExtraRepaymentSimulation,
  type PlanMonthAllocation,
  type PlanMonth,
  type DebtFreePlan,
} from "./loanPayoff.js";

export {
  estimateEarlyClosure,
  type EarlyClosureInput,
  type EarlyClosureEstimate,
} from "./loanClosure.js";
