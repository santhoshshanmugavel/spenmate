/**
 * Canonical provider-boundary field policy (SEC-14 / R1, spec v2.1 §D).
 *
 * Lives in `packages/domain/core` (dependency-free) and is re-exported by
 * `packages/domain/application`, so every provider-bound path (AI orchestrator,
 * MCP envelopes) classifies with the same policy instead of a local copy.
 *
 * Rules applied here:
 * - A field annotated `money`, `ratio`, `private` or `opaque` is masked under
 *   Privacy ON and taints its descendants (monotonic path-taint).
 * - Fields that are safe to show (`identifier`, `count`, `date`, `currency`,
 *   `text`) are annotated explicitly; anything NOT listed falls back to
 *   `opaque` (fail closed), never to "safe by name".
 * - `currency` is always a valid ISO code by contract and is never masked; a
 *   Money value with a missing/invalid currency is masked whole by the
 *   classifier regardless of this policy.
 */
import type { FieldPolicy, SensitiveGroups } from "./providerBoundary.js";

export const PROVIDER_FIELD_POLICY = {
  // ── money ────────────────────────────────────────────────────────────────
  amount: "money",
  amountMinor: "money",
  amountMinorUnits: "money",
  balance: "money",
  balanceMinor: "money",
  netWorth: "money",
  netWorthMinor: "money",
  totalAssets: "money",
  totalAssetsMinor: "money",
  totalLiabilities: "money",
  totalLiabilitiesMinor: "money",
  safeToSpend: "money",
  safeToSpendMinor: "money",
  ownedSpendable: "money",
  ownedSpendableMinor: "money",
  creditAvailable: "money",
  availableBalance: "money",
  estimatedAmountMinor: "money",
  expectedAmountMinor: "money",
  creditAvailableMinor: "money",
  creditLimit: "money",
  creditLimitMinor: "money",
  creditUsed: "money",
  creditUsedMinor: "money",
  limitMinor: "money",
  marketValueMinor: "money",
  minimumAmountDue: "money",
  minimumAmountDueMinor: "money",
  outstanding: "money",
  outstandingMinor: "money",
  cardDebtMinor: "money",
  incomeMinor: "money",
  expenseMinor: "money",
  budgetMinor: "money",
  targetMinor: "money",
  contributionMinor: "money",
  dueMinor: "money",
  paidMinor: "money",
  spendMinor: "money",

  // ── ratios (Money-derived; masked under Privacy ON) ─────────────────────
  utilization: "ratio",
  utilizationRatio: "ratio",
  ratio: "ratio",
  percent: "ratio",
  percentage: "ratio",
  progress: "ratio",

  // ── counts (safe) ───────────────────────────────────────────────────────
  count: "count",
  total: "count",
  totalCount: "count",
  netCount: "count",
  page: "count",
  pageSize: "count",
  itemCount: "count",
  hasMore: "count",
  ok: "count",
  isError: "count",
  success: "count",

  // ── identifiers (safe) ──────────────────────────────────────────────────
  id: "identifier",
  accountId: "identifier",
  obligationId: "identifier",
  transactionId: "identifier",
  userId: "identifier",
  conversationId: "identifier",
  toolCallId: "identifier",
  confirmationId: "identifier",
  goalId: "identifier",
  billId: "identifier",
  budgetId: "identifier",
  categoryId: "identifier",
  relationshipId: "identifier",
  cardId: "identifier",
  employmentId: "identifier",
  batchId: "identifier",
  sessionId: "identifier",
  requestId: "identifier",

  // ── dates (safe) ────────────────────────────────────────────────────────
  date: "date",
  occurredAt: "date",
  createdAt: "date",
  updatedAt: "date",
  dueDate: "date",
  expectedDate: "date",
  expiresAt: "date",
  timestamp: "date",
  effectiveFrom: "date",
  effectiveTo: "date",

  // ── currency (never masked; valid ISO by contract) ──────────────────────
  currency: "currency",
  preferredCurrency: "currency",

  // ── explicitly safe text ────────────────────────────────────────────────
  name: "text",
  title: "text",
  summary: "text",
  message: "text",
  description: "text",
  label: "text",
  status: "text",
  // MCP propose results carry this navigational pointer (relative path with two
  // UUID query params, both identifier-declared). If it stayed undeclared it
  // would classify opaque and be masked under Privacy ON, hiding the one
  // confirmation surface this field exists to advertise.
  approvalPath: "text",
  type: "text",
  kind: "text",
  code: "text",
  error: "text",
  reason: "text",
  note: "text",
  state: "text",
  private: "text",
  masked: "text",
  redacted: "text",

  // ── snake_case DB-row aliases (raw rows reach MCP envelopes) ────────────
  amount_minor: "money",
  balance_minor: "money",
  credit_limit_minor: "money",
  credit_used_minor: "money",
  available_credit_minor: "money",
  card_debt_minor: "money",
  outstanding_minor: "money",
  minimum_amount_due_minor: "money",
  statement_balance_minor: "money",
  paid_minor: "money",
  remaining_minor: "money",
  current_bill_amount_minor: "money",
  current_outstanding_minor: "money",
  open_cycle_balance_minor: "money",
  total_assets_minor: "money",
  total_liabilities_minor: "money",
  net_worth_minor: "money",
  market_value_minor: "money",
  income_minor: "money",
  expense_minor: "money",
  budget_minor: "money",
  spend_minor: "money",
  currentBudgetMinor: "money",
  current_budget_minor: "money",
  openCycleBalanceMinor: "money",
  utilization_percent: "ratio",
  group_utilization_percent: "ratio",

  // ── more dates ─────────────────────────────────────────────────────────
  occurred_at: "date",
  created_at: "date",
  updated_at: "date",
  due_date: "date",
  statement_date: "date",
  period_start: "date",
  period_end: "date",
  currentBillDueDate: "date",
  nextBillDueDate: "date",
  cycleStart: "date",
  cycleEnd: "date",
  statementDate: "date",
  balanceAsOf: "date",
  periodStart: "date",
  periodEnd: "date",

  // ── structural containers (children keep their own annotation) ──────────
  // AiContext.identity is exactly { userId: identifier, preferredCurrency:
  // currency } -- both already declared safe. Declaring the container is what
  // R1 spec §D requires ("unknown top-level -> only if schema-declared
  // safe"); an undeclared child inside it still classifies opaque and masks.
  identity: "text",
  // AiContext.financialSnapshot is { safeToSpend: money, accounts: container };
  // declaring the wrapper lets each member keep its own (masking) annotation.
  financialSnapshot: "text",

  // ── collection containers (elements are classified per element key) ────
  statements: "text",
  transactions: "text",
  accounts: "text",
  goals: "text",
  bills: "text",
  upcomingBills: "text",
  budgets: "text",
  categories: "text",
  plans: "text",
  items: "text",
  entries: "text",
  pagination: "text",
  rows: "text",
  records: "text",
  members: "text",
  contributions: "text",
  payments: "text",
  obligations: "text",
  cards: "text",
  breakdown: "text",

  // ── more safe text ─────────────────────────────────────────────────────
  merchant: "text",
  merchantName: "text",
  categoryName: "text",
  accountName: "text",
  cardName: "text",
  paymentStatus: "text",
  direction: "text",
  frequency: "text",
  period: "text",
  unit: "text",
  timezone: "text",
  version: "text",
  source: "text",
} as const satisfies FieldPolicy;

/**
 * Complementary fields masked together: exposing one while the others stay
 * visible would let a derived value be reconstructed. Grouped fields are
 * masked when ANY member's annotation is sensitive.
 */
export const PROVIDER_SENSITIVE_GROUPS = [
  ["creditLimitMinor", "creditUsedMinor", "creditAvailableMinor"],
  ["creditLimit", "creditUsed", "availableCredit"],
] as const satisfies SensitiveGroups;
