/**
 * Debt payoff simulation: strategy comparison, extra-repayment simulation and
 * debt-free plans.
 *
 * Pure and deterministic: explicit inputs, explicit dates, integer minor units
 * throughout. Monthly interest is `balance * rateBps / 120000` through Money's
 * exact rational arithmetic (bank rounding), and balances are tracked in
 * integer minor units so no floating-point enters the result.
 *
 * Rates are required to be known. A caller that does not know a debt's rate
 * must not pass zero -- zero means "interest-free", which is a different fact.
 *
 * A simulation that cannot make principal progress on every debt fails with
 * `payment_below_interest` instead of looping or silently letting one debt
 * grow; a simulation that exceeds its horizon reports incompleteness instead
 * of inventing a payoff date.
 */

import { Money, type CurrencyCode } from "./Money.js";
import { addLoanPeriods } from "./loanAmortization.js";
import { fail, isValidIsoDate, ok, type Result } from "./loanTypes.js";

// ── Types ──────────────────────────────────────────────────────────────────

export interface DebtInput {
  readonly id: string;
  readonly balance: Money;
  readonly annualRateBps: number;
  /** Contractual minimum payment per month. */
  readonly minimumPayment: Money;
}

export type PayoffStrategy = "avalanche" | "snowball" | "custom";

export interface PayoffSimulationInput {
  readonly debts: readonly DebtInput[];
  /** Extra paid every month on top of minimums. */
  readonly extraMonthly: Money;
  readonly strategy: PayoffStrategy;
  readonly priorityOrder?: readonly string[];
  readonly maxMonths?: number;
}

export interface DebtPayoffEntry {
  readonly debtId: string;
  readonly payoffMonth: number;
}

export interface PayoffSimulationResult {
  readonly strategy: PayoffStrategy;
  readonly months: number;
  readonly totalInterest: Money;
  readonly totalPaid: Money;
  readonly payoffOrder: readonly DebtPayoffEntry[];
  readonly completed: boolean;
  readonly assumptions: readonly string[];
}

export interface PayoffComparison {
  readonly results: readonly PayoffSimulationResult[];
  /** Lowest-interest strategy; only set when every simulation completed. */
  readonly best?: PayoffStrategy;
  readonly savingsVsMinimum: Money;
}

export interface ExtraRepaymentSimulation {
  readonly baseline: PayoffSimulationResult;
  readonly withExtra: PayoffSimulationResult;
  readonly interestSaved: Money;
  readonly monthsSaved: number;
  readonly assumptions: readonly string[];
}

export interface PlanMonthAllocation {
  readonly debtId: string;
  readonly amount: Money;
}

export interface PlanMonth {
  readonly month: number;
  readonly payment: Money;
  readonly allocations: readonly PlanMonthAllocation[];
  readonly remainingBalance: Money;
}

export interface DebtFreePlan {
  readonly feasible: boolean;
  readonly reason?: "capacity_below_minimums" | "horizon_exceeded";
  readonly months: readonly PlanMonth[];
  readonly debtFreeMonth?: number;
  readonly debtFreeDate?: string;
  readonly totalInterest: Money;
  readonly peakPayment: Money;
  readonly capacityUtilizationBps: number;
  readonly assumptions: readonly string[];
}

const DEFAULT_MAX_MONTHS = 1200;
const MONTHLY_RATE_DENOMINATOR = 120_000n;

const SIMULATION_ASSUMPTIONS = [
  "Interest compounds monthly at annualRateBps / 12.",
  "Contractual minimums are paid first; the remainder goes to one target in strategy order.",
  "No new borrowing, fees or penalties are modeled, and rates stay constant.",
  "Unknown rates are not represented: callers must not pass zero for an unknown rate.",
] as const;

// ── Internal simulation ────────────────────────────────────────────────────

interface DebtState {
  readonly debt: DebtInput;
  balance: Money;
}

interface RunOptions {
  readonly debts: readonly DebtInput[];
  readonly currency: CurrencyCode;
  readonly strategy: PayoffStrategy;
  readonly priorityOrder?: readonly string[];
  readonly maxMonths: number;
  /** Exactly one of these drives the monthly pool. */
  readonly extraMonthly?: Money;
  readonly capacityMonthly?: Money;
  readonly lumpSum?: Money;
  readonly lumpSumMonth?: number;
  readonly recordPlan?: boolean;
}

interface RunOutcome {
  readonly months: readonly PlanMonth[];
  readonly totalInterest: Money;
  readonly totalPaid: Money;
  readonly completed: boolean;
  readonly payoffOrder: readonly DebtPayoffEntry[];
  readonly peakPayment: Money;
}

function validateDebts(debts: readonly DebtInput[], currency: CurrencyCode): Result<void> {
  const ids = new Set<string>();
  for (const debt of debts) {
    if (ids.has(debt.id)) return fail("invalid_terms", `Duplicate debt id "${debt.id}"`);
    ids.add(debt.id);
    if (debt.balance.isNegative()) return fail("negative_amount", "Debt balance cannot be negative", { id: debt.id });
    if (debt.balance.currencyCode !== currency || debt.minimumPayment.currencyCode !== currency) {
      return fail("currency_mismatch", "All debts must share one currency");
    }
    if (!Number.isInteger(debt.annualRateBps) || debt.annualRateBps < 0 || debt.annualRateBps > 10_000) {
      return fail("invalid_rate", "Debt rate must be integer basis points in [0, 10000]", { id: debt.id });
    }
    if (debt.balance.isPositive() && !debt.minimumPayment.isPositive()) {
      return fail("invalid_terms", "A debt with a positive balance needs a positive minimum payment", {
        id: debt.id,
      });
    }
  }
  return ok(undefined);
}

function validateAmount(amount: Money, currency: CurrencyCode, field: string): Result<void> {
  if (amount.currencyCode !== currency) {
    return fail("currency_mismatch", `${field} currency must match the debt currency`, {
      field,
      currency: amount.currencyCode,
    });
  }
  if (amount.isNegative()) return fail("negative_amount", `${field} cannot be negative`, { field });
  return ok(undefined);
}

function orderActive(states: readonly DebtState[], strategy: PayoffStrategy, priority: readonly string[]): DebtState[] {
  const active = states.filter((s) => s.balance.isPositive());
  const byId = (a: DebtState, b: DebtState) => (a.debt.id < b.debt.id ? -1 : a.debt.id > b.debt.id ? 1 : 0);
  if (strategy === "avalanche") {
    return active.sort((a, b) => b.debt.annualRateBps - a.debt.annualRateBps || byId(a, b));
  }
  if (strategy === "snowball") {
    return active.sort((a, b) => a.balance.compareTo(b.balance) || byId(a, b));
  }
  const rank = new Map(priority.map((id, index) => [id, index]));
  return active.sort((a, b) => (rank.get(a.debt.id) ?? Infinity) - (rank.get(b.debt.id) ?? Infinity) || byId(a, b));
}

function runPayoff(options: RunOptions): Result<RunOutcome> {
  const { currency } = options;
  const validation = validateDebts(options.debts, currency);
  if (!validation.ok) return fail(validation.error.code, validation.error.message, validation.error.details);

  if (options.strategy === "custom" && options.debts.length > 0) {
    const order = options.priorityOrder;
    if (order === undefined || order.length !== options.debts.length || new Set(order).size !== order.length) {
      return fail("invalid_order", "Custom strategy requires a priority order containing each debt exactly once");
    }
    for (const id of order) {
      if (!options.debts.some((d) => d.id === id)) {
        return fail("invalid_order", `Priority order references unknown debt "${id}"`);
      }
    }
  }
  if (!Number.isInteger(options.maxMonths) || options.maxMonths <= 0) {
    return fail("invalid_terms", "maxMonths must be a positive integer");
  }
  if (options.lumpSum !== undefined) {
    const lump = validateAmount(options.lumpSum, currency, "lumpSum");
    if (!lump.ok) return fail(lump.error.code, lump.error.message, lump.error.details);
    if (
      options.lumpSumMonth === undefined ||
      !Number.isInteger(options.lumpSumMonth) ||
      options.lumpSumMonth < 1 ||
      options.lumpSumMonth > options.maxMonths
    ) {
      return fail("invalid_simulation", "A lump sum requires a month within the horizon");
    }
  }

  const states: DebtState[] = options.debts.map((debt) => ({ debt, balance: debt.balance }));
  const months: PlanMonth[] = [];
  const payoffOrder: DebtPayoffEntry[] = [];
  let totalInterest = Money.zero(currency);
  let totalPaid = Money.zero(currency);
  let peakPayment = Money.zero(currency);
  const priority = options.priorityOrder ?? [];

  while (states.some((s) => s.balance.isPositive())) {
    if (months.length >= options.maxMonths) {
      return ok({ months, totalInterest, totalPaid, completed: false, payoffOrder, peakPayment });
    }
    const month = months.length + 1;

    // 1. Accrued interest, tracking each debt's opening balance.
    const openings = new Map<string, Money>();
    let interestThisMonth = Money.zero(currency);
    for (const state of states) {
      if (!state.balance.isPositive()) continue;
      openings.set(state.debt.id, state.balance);
      const interest = state.balance.multiplyRational(BigInt(state.debt.annualRateBps), MONTHLY_RATE_DENOMINATOR);
      state.balance = state.balance.add(interest);
      interestThisMonth = interestThisMonth.add(interest);
    }

    const ordered = orderActive(states, options.strategy, priority);

    const allocations = new Map<string, Money>();
    const addAllocation = (id: string, amount: Money) => {
      if (!amount.isPositive()) return;
      allocations.set(id, (allocations.get(id) ?? Money.zero(currency)).add(amount));
    };

    // 2. Optional one-time lump sum against the first target.
    let lumpApplied = Money.zero(currency);
    const lumpTarget = ordered[0];
    if (options.lumpSum !== undefined && options.lumpSumMonth === month && lumpTarget !== undefined) {
      lumpApplied = Money.min(options.lumpSum, lumpTarget.balance);
      lumpTarget.balance = lumpTarget.balance.subtract(lumpApplied);
      addAllocation(lumpTarget.debt.id, lumpApplied);
    }

    // 3. Monthly pool.
    const minimumsDue = Money.sum(
      currency,
      ordered.map((s) => Money.min(s.debt.minimumPayment, s.balance)),
    );
    let pool: Money;
    if (options.capacityMonthly !== undefined) {
      pool = options.capacityMonthly;
      if (pool.lessThan(minimumsDue)) {
        return fail("infeasible_plan", "Monthly capacity is below the contractual minimums", {
          capacity: pool.toString(),
          minimums: minimumsDue.toString(),
        });
      }
    } else {
      pool = minimumsDue.add(options.extraMonthly ?? Money.zero(currency));
    }
    const budget = pool;

    // 4. Minimums first (each debt once), then the remainder in strategy order.
    for (const state of ordered) {
      const pay = Money.min(Money.min(state.debt.minimumPayment, state.balance), pool);
      state.balance = state.balance.subtract(pay);
      pool = pool.subtract(pay);
      addAllocation(state.debt.id, pay);
    }
    for (const state of ordered) {
      if (!pool.isPositive()) break;
      if (!state.balance.isPositive()) continue;
      const pay = Money.min(pool, state.balance);
      state.balance = state.balance.subtract(pay);
      pool = pool.subtract(pay);
      addAllocation(state.debt.id, pay);
    }

    const paidThisMonth = budget.subtract(pool);
    const cashThisMonth = paidThisMonth.add(lumpApplied);
    if (!cashThisMonth.subtract(interestThisMonth).isPositive()) {
      return fail(
        "payment_below_interest",
        "Monthly payments do not reduce principal; the debt would never be repaid",
        { month, paid: cashThisMonth.toString(), interest: interestThisMonth.toString() },
      );
    }

    // 5. Every individual debt must make progress -- one debt may not grow
    //    while another's overpayment hides it.
    for (const state of states) {
      const opening = openings.get(state.debt.id);
      if (opening !== undefined && state.balance.greaterThan(opening)) {
        return fail(
          "payment_below_interest",
          "At least one debt grows because its payment does not cover interest",
          { month, debtId: state.debt.id, opening: opening.toString(), closing: state.balance.toString() },
        );
      }
    }

    totalInterest = totalInterest.add(interestThisMonth);
    totalPaid = totalPaid.add(cashThisMonth);
    if (paidThisMonth.greaterThan(peakPayment)) peakPayment = paidThisMonth;

    // 6. Deterministic payoff order: strategy order, not input-array order.
    for (const state of ordered) {
      if (
        state.debt.balance.isPositive() &&
        !state.balance.isPositive() &&
        !payoffOrder.some((e) => e.debtId === state.debt.id)
      ) {
        payoffOrder.push({ debtId: state.debt.id, payoffMonth: month });
        state.balance = Money.zero(currency);
      }
    }

    if (options.recordPlan) {
      const remaining = Money.sum(
        currency,
        states.map((s) => s.balance),
      );
      months.push({
        month,
        payment: paidThisMonth,
        allocations: [...allocations.entries()].map(([debtId, amount]) => ({ debtId, amount })),
        remainingBalance: remaining,
      });
    } else {
      months.push({ month, payment: paidThisMonth, allocations: [], remainingBalance: Money.zero(currency) });
    }
  }

  return ok({ months, totalInterest, totalPaid, completed: true, payoffOrder, peakPayment });
}

function toSimulationResult(strategy: PayoffStrategy, outcome: RunOutcome): PayoffSimulationResult {
  return {
    strategy,
    months: outcome.months.length,
    totalInterest: outcome.totalInterest,
    totalPaid: outcome.totalPaid,
    payoffOrder: outcome.payoffOrder,
    completed: outcome.completed,
    assumptions: SIMULATION_ASSUMPTIONS,
  };
}

function resolveCurrency(debts: readonly DebtInput[], fallback: CurrencyCode): CurrencyCode {
  return debts[0]?.balance.currencyCode ?? fallback;
}

function validateHorizon(maxMonths: number | undefined): Result<number> {
  const horizon = maxMonths ?? DEFAULT_MAX_MONTHS;
  if (!Number.isInteger(horizon) || horizon <= 0) {
    return fail("invalid_terms", "maxMonths must be a positive integer", { maxMonths });
  }
  return ok(horizon);
}

// ── Public API ─────────────────────────────────────────────────────────────

/**
 * Simulates a payoff strategy with a fixed extra monthly amount.
 * Fails when the horizon is exceeded or principal never reduces.
 */
export function simulatePayoff(input: PayoffSimulationInput): Result<PayoffSimulationResult> {
  const currency = resolveCurrency(input.debts, input.extraMonthly.currencyCode);
  const extra = validateAmount(input.extraMonthly, currency, "extraMonthly");
  if (!extra.ok) return fail(extra.error.code, extra.error.message, extra.error.details);
  const horizon = validateHorizon(input.maxMonths);
  if (!horizon.ok) return fail(horizon.error.code, horizon.error.message, horizon.error.details);

  const outcome = runPayoff({
    debts: input.debts,
    currency,
    strategy: input.strategy,
    priorityOrder: input.priorityOrder,
    maxMonths: horizon.value,
    extraMonthly: input.extraMonthly,
  });
  if (!outcome.ok) return fail(outcome.error.code, outcome.error.message, outcome.error.details);
  if (!outcome.value.completed) {
    return fail("term_exceeds_cap", "Payoff simulation exceeded its horizon", { maxMonths: horizon.value });
  }
  return ok(toSimulationResult(input.strategy, outcome.value));
}

/**
 * Compares avalanche and snowball (and custom, when an order is supplied).
 *
 * `best` is only set when every strategy completed; strategies are never
 * ranked on partial data. Ties resolve deterministically
 * (avalanche < snowball < custom).
 */
export function comparePayoffStrategies(input: {
  readonly debts: readonly DebtInput[];
  readonly extraMonthly: Money;
  readonly customOrder?: readonly string[];
  readonly maxMonths?: number;
}): Result<PayoffComparison> {
  const currency = resolveCurrency(input.debts, input.extraMonthly.currencyCode);
  const extra = validateAmount(input.extraMonthly, currency, "extraMonthly");
  if (!extra.ok) return fail(extra.error.code, extra.error.message, extra.error.details);
  const horizon = validateHorizon(input.maxMonths);
  if (!horizon.ok) return fail(horizon.error.code, horizon.error.message, horizon.error.details);

  const strategies: PayoffStrategy[] =
    input.customOrder === undefined ? ["avalanche", "snowball"] : ["avalanche", "snowball", "custom"];
  const results: PayoffSimulationResult[] = [];
  for (const strategy of strategies) {
    const simulated = simulatePayoff({
      debts: input.debts,
      extraMonthly: input.extraMonthly,
      strategy,
      priorityOrder: input.customOrder,
      maxMonths: horizon.value,
    });
    if (!simulated.ok) return fail(simulated.error.code, simulated.error.message, simulated.error.details);
    results.push(simulated.value);
  }

  const baselineRun = runPayoff({
    debts: input.debts,
    currency,
    strategy: "avalanche",
    maxMonths: horizon.value,
    extraMonthly: Money.zero(currency),
  });
  if (!baselineRun.ok) return fail(baselineRun.error.code, baselineRun.error.message, baselineRun.error.details);
  if (!baselineRun.value.completed) {
    return fail("term_exceeds_cap", "Minimum-only baseline exceeded its horizon");
  }

  const order: PayoffStrategy[] = ["avalanche", "snowball", "custom"];
  const best = results.reduce<PayoffSimulationResult | undefined>((winner, candidate) => {
    if (winner === undefined) return candidate;
    if (candidate.totalInterest.lessThan(winner.totalInterest)) return candidate;
    if (candidate.totalInterest.equals(winner.totalInterest) && order.indexOf(candidate.strategy) < order.indexOf(winner.strategy)) {
      return candidate;
    }
    return winner;
  }, undefined);

  const bestInterest = best?.totalInterest ?? Money.zero(currency);
  return ok({
    results,
    ...(best !== undefined ? { best: best.strategy } : {}),
    savingsVsMinimum: baselineRun.value.totalInterest.subtract(bestInterest),
  });
}

/**
 * Compares paying only minimums with paying an extra monthly amount and/or a
 * one-time lump sum. Never implies guaranteed savings: interest is contractual
 * model output, not a lender quote.
 */
export function simulateExtraRepayment(input: {
  readonly debts: readonly DebtInput[];
  readonly extraMonthly: Money;
  readonly strategy?: PayoffStrategy;
  readonly priorityOrder?: readonly string[];
  readonly lumpSum?: Money;
  readonly lumpSumMonth?: number;
  readonly maxMonths?: number;
}): Result<ExtraRepaymentSimulation> {
  const strategy = input.strategy ?? "avalanche";
  const currency = resolveCurrency(input.debts, input.extraMonthly.currencyCode);
  const horizon = validateHorizon(input.maxMonths);
  if (!horizon.ok) return fail(horizon.error.code, horizon.error.message, horizon.error.details);

  const extra = validateAmount(input.extraMonthly, currency, "extraMonthly");
  if (!extra.ok) return fail(extra.error.code, extra.error.message, extra.error.details);
  if (input.lumpSum !== undefined) {
    const lump = validateAmount(input.lumpSum, currency, "lumpSum");
    if (!lump.ok) return fail(lump.error.code, lump.error.message, lump.error.details);
    if (
      input.lumpSumMonth === undefined ||
      !Number.isInteger(input.lumpSumMonth) ||
      input.lumpSumMonth < 1 ||
      input.lumpSumMonth > horizon.value
    ) {
      return fail("invalid_simulation", "A lump sum requires a month within the horizon");
    }
  }

  const baselineRun = runPayoff({
    debts: input.debts,
    currency,
    strategy,
    priorityOrder: input.priorityOrder,
    maxMonths: horizon.value,
    extraMonthly: Money.zero(currency),
  });
  if (!baselineRun.ok) return fail(baselineRun.error.code, baselineRun.error.message, baselineRun.error.details);
  if (!baselineRun.value.completed) return fail("term_exceeds_cap", "Baseline simulation exceeded its horizon");

  const extraRun = runPayoff({
    debts: input.debts,
    currency,
    strategy,
    priorityOrder: input.priorityOrder,
    maxMonths: horizon.value,
    extraMonthly: input.extraMonthly,
    lumpSum: input.lumpSum,
    lumpSumMonth: input.lumpSumMonth,
  });
  if (!extraRun.ok) return fail(extraRun.error.code, extraRun.error.message, extraRun.error.details);
  if (!extraRun.value.completed) return fail("term_exceeds_cap", "Extra-repayment simulation exceeded its horizon");

  const baseline = toSimulationResult(strategy, baselineRun.value);
  const withExtra = toSimulationResult(strategy, extraRun.value);
  return ok({
    baseline,
    withExtra,
    interestSaved: baseline.totalInterest.subtract(withExtra.totalInterest),
    monthsSaved: baseline.months - withExtra.months,
    assumptions: SIMULATION_ASSUMPTIONS,
  });
}

/**
 * Builds a deterministic month-by-month debt-free plan for a fixed monthly
 * budget. When the budget cannot cover contractual minimums, a minimum-only
 * plan is returned with `feasible: false`. When the horizon is exceeded, the
 * partial plan is returned with `reason: "horizon_exceeded"`.
 */
export function generateDebtFreePlan(input: {
  readonly debts: readonly DebtInput[];
  readonly capacityMonthly: Money;
  readonly strategy: PayoffStrategy;
  readonly priorityOrder?: readonly string[];
  readonly startDate: string;
  readonly horizonMonths?: number;
}): Result<DebtFreePlan> {
  const currency = resolveCurrency(input.debts, input.capacityMonthly.currencyCode);
  const horizon = input.horizonMonths ?? 360;
  if (!Number.isInteger(horizon) || horizon <= 0) {
    return fail("invalid_terms", "horizonMonths must be a positive integer");
  }
  if (!isValidIsoDate(input.startDate)) {
    return fail("invalid_terms", "startDate must be a valid ISO date", { startDate: input.startDate });
  }
  const capacityCheck = validateAmount(input.capacityMonthly, currency, "capacityMonthly");
  if (!capacityCheck.ok) {
    return fail(capacityCheck.error.code, capacityCheck.error.message, capacityCheck.error.details);
  }
  const validation = validateDebts(input.debts, currency);
  if (!validation.ok) return fail(validation.error.code, validation.error.message, validation.error.details);

  const minimums = Money.sum(
    currency,
    input.debts.map((d) => (d.balance.isPositive() ? d.minimumPayment : Money.zero(currency))),
  );
  const feasible = input.capacityMonthly.greaterThanOrEqual(minimums);
  const capacity = feasible ? input.capacityMonthly : minimums;

  const run = runPayoff({
    debts: input.debts,
    currency,
    strategy: input.strategy,
    priorityOrder: input.priorityOrder,
    maxMonths: horizon,
    capacityMonthly: capacity,
    recordPlan: true,
  });
  if (!run.ok) return fail(run.error.code, run.error.message, run.error.details);

  const outcome = run.value;
  const months = outcome.months;
  const debtFreeMonth = outcome.completed ? months.length : undefined;
  let debtFreeDate: string | undefined;
  if (debtFreeMonth !== undefined) {
    const date = addLoanPeriods(input.startDate, "monthly", debtFreeMonth);
    if (!date.ok) return fail(date.error.code, date.error.message, date.error.details);
    debtFreeDate = date.value;
  }

  const capacityUtilizationBps = capacity.isPositive()
    ? Number((outcome.peakPayment.amountMinorUnits * 10_000n) / capacity.amountMinorUnits)
    : 0;

  return ok({
    feasible: feasible && outcome.completed,
    ...(feasible ? {} : { reason: "capacity_below_minimums" as const }),
    ...(!outcome.completed ? { reason: "horizon_exceeded" as const } : {}),
    months,
    ...(debtFreeMonth !== undefined ? { debtFreeMonth } : {}),
    ...(debtFreeDate !== undefined ? { debtFreeDate } : {}),
    totalInterest: outcome.totalInterest,
    peakPayment: outcome.peakPayment,
    capacityUtilizationBps,
    assumptions: SIMULATION_ASSUMPTIONS,
  });
}
