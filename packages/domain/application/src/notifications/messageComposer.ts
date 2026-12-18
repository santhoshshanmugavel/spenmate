/**
 * Spensa notification message composer.
 *
 * Rules decide WHEN something matters.
 * Spensa decides HOW to explain it.
 *
 * All financial values passed to this module are pre-calculated by the
 * deterministic domain layer. This module only decides phrasing — never
 * financial truth. It uses high-quality templates that match Spensa's
 * voice: calm, human, contextual, non-robotic. No em dashes.
 *
 * Guidelines enforced here:
 * - No "Your budget utilization has reached X%" (banking alert language)
 * - No "As your financial assistant..." / "Based on the information..."
 * - No over-celebration of routine events
 * - Amounts shown in major currency units (₹500 not ₹50000 minor)
 * - Uses "you" not "the user"
 * - Short. One or two sentences max.
 */

export type NotificationEventType =
  | "BUDGET_50" | "BUDGET_80" | "BUDGET_90" | "BUDGET_100" | "BUDGET_OVER"
  | "BALANCE_LOW" | "BALANCE_ZERO" | "BALANCE_NEGATIVE"
  | "CREDIT_50" | "CREDIT_80" | "CREDIT_90" | "CREDIT_100"
  | "GOAL_CONTRIBUTION" | "GOAL_25" | "GOAL_50" | "GOAL_75" | "GOAL_90" | "GOAL_COMPLETED"
  | "GOAL_PLAN_UPCOMING" | "GOAL_PLAN_DUE" | "GOAL_PLAN_MISSED"
  | "BILL_7_DAYS" | "BILL_3_DAYS" | "BILL_1_DAY" | "BILL_DUE_TODAY" | "BILL_OVERDUE" | "BILL_AMOUNT_CHANGED"
  | "COMMITMENT_7_DAYS" | "COMMITMENT_3_DAYS" | "COMMITMENT_1_DAY" | "COMMITMENT_DUE_TODAY" | "COMMITMENT_OVERDUE" | "COMMITMENT_SHORTFALL"
  | "COMMITMENT_AUTO_PAID" | "COMMITMENT_AUTO_PAY_FAILED" | "COMMITMENT_AUTO_PROTECTED" | "COMMITMENT_PREPARATION"
  | "CC_STATEMENT_7_DAYS" | "CC_STATEMENT_TODAY"
  | "CC_PAYMENT_7_DAYS" | "CC_PAYMENT_3_DAYS" | "CC_PAYMENT_1_DAY" | "CC_PAYMENT_TODAY" | "CC_PAYMENT_OVERDUE"
  | "PLAN_ITEM_7_DAYS" | "PLAN_ITEM_3_DAYS" | "PLAN_ITEM_1_DAY" | "PLAN_ITEM_DUE_TODAY" | "PLAN_ITEM_OVERDUE"
  | "PLAN_BUDGET_80" | "PLAN_BUDGET_OVER" | "PLAN_COMPLETED"
  | "TRANSACTION_LARGE" | "TRANSACTION_UNUSUAL"
  | "SECURITY_PASSWORD_CHANGED" | "SECURITY_NEW_LOGIN" | "SECURITY_2FA_CHANGED"
  | "GMAIL_CONNECTED" | "GMAIL_CONNECTION_ERROR" | "MCP_CONNECTED" | "MCP_REVOKED"
  | "WEEKLY_SUMMARY" | "MONTHLY_SUMMARY" | "DAILY_SUMMARY"
  | "VEHICLE_MAINTENANCE_DUE" | "VEHICLE_MAINTENANCE_OVERDUE"
  | "VEHICLE_ODOMETER_DUE" | "VEHICLE_ODOMETER_OVERDUE"
  | "VEHICLE_DOCUMENT_EXPIRING_30" | "VEHICLE_DOCUMENT_EXPIRING_7" | "VEHICLE_DOCUMENT_EXPIRING_1" | "VEHICLE_DOCUMENT_EXPIRED"
  | "VEHICLE_FUEL_LOGGED";

export interface NotificationMessage {
  title: string;
  body: string;
  /** Optional richer body used only for Telegram; falls back to `body` if absent. */
  telegramBody?: string;
  /** Optional subject override for email channel; falls back to `title` if absent. */
  emailSubject?: string;
  /** Optional structured mrkdwn body for Slack section text; falls back to `body` if absent. */
  slackBody?: string;
}

export interface ComposeOptions {
  /**
   * When true, financial notifications are rendered with a privacy-safe
   * variant that masks amounts and entity names. Security + integration
   * events are never masked -- they must stay actionable regardless of
   * privacy mode. See `isFinanciallySensitiveEvent` below.
   *
   * The caller (notification delivery engine) is responsible for reading
   * `profiles.privacy_mode_enabled` and passing it in. Templates NEVER
   * reach for the profile themselves -- the decision is centralized here
   * (Spec Phase 0.1).
   */
  privacyMode?: boolean;
}

function fmt(amountMinor: number, currency = "INR"): string {
  const major = amountMinor / 100;
  if (currency === "INR") {
    return `₹${major.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
  }
  return `${major.toLocaleString("en-US", { maximumFractionDigits: 0 })} ${currency}`;
}

function daysLabel(days: number): string {
  if (days === 1) return "tomorrow";
  if (days === 0) return "today";
  return `in ${days} days`;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Events whose message must stay actionable even in Privacy Mode (Spec
 * Phase 0.2 "amounts, balances, spending, goal/commitment/plan/loan/CC
 * amounts" are masked; security + integration + summary categories are
 * not financial-value disclosures). The engine still delivers everything
 * -- the choice is only whether to swap in the privacy-safe template.
 */
const NEVER_MASKED_EVENTS: ReadonlySet<NotificationEventType> = new Set([
  "SECURITY_PASSWORD_CHANGED",
  "SECURITY_NEW_LOGIN",
  "SECURITY_2FA_CHANGED",
  "GMAIL_CONNECTED",
  "GMAIL_CONNECTION_ERROR",
  "MCP_CONNECTED",
  "MCP_REVOKED",
  // Summaries aggregate data the user has already seen; they must always
  // include real financial data to be useful. Generic "ready in Spenmate"
  // text is worse than useless when the user has actual transactions.
  "DAILY_SUMMARY",
  "WEEKLY_SUMMARY",
  "MONTHLY_SUMMARY",
]);

export function isFinanciallySensitiveEvent(eventType: NotificationEventType): boolean {
  return !NEVER_MASKED_EVENTS.has(eventType);
}

/**
 * Appends a short "Part of your X plan" clause when the rule layer attached
 * Plan context to an otherwise unrelated Commitment, Goal, or Account event
 * (Gate 9, mirroring Gate 8's read-only Plan-context composition). This
 * never changes which event fired or the financial values already in the
 * message -- it only adds context about which Plan the underlying entity
 * belongs to.
 */
function planContextSuffix(planNames: string[] | undefined): string {
  if (!planNames || planNames.length === 0) return "";
  if (planNames.length === 1) return ` Part of your ${planNames[0]} plan.`;
  const last = planNames[planNames.length - 1];
  const rest = planNames.slice(0, -1).join(", ");
  return ` Part of your ${rest} and ${last} plans.`;
}

export function composeNotificationMessage(
  eventType: NotificationEventType,
  context: Record<string, unknown>,
  options?: ComposeOptions,
): NotificationMessage {
  // Centralized privacy decision (Spec Phase 0.1): if privacy is on AND
  // this event discloses financial values, swap in the privacy-safe
  // template BEFORE any channel-specific formatting runs. This way the
  // same stripped payload reaches in-app + Telegram, and templates below
  // never need to remember to check privacyMode themselves.
  if (options?.privacyMode && isFinanciallySensitiveEvent(eventType)) {
    return composePrivateMessage(eventType, context);
  }

  const message = composeCore(eventType, context);
  const suffix = planContextSuffix(context.planNames as string[] | undefined);
  if (!suffix) return message;
  return {
    ...message,
    body: message.body + suffix,
    telegramBody: (message.telegramBody ?? message.body) + suffix,
  };
}

/**
 * Privacy-safe templates. One short, context-preserving line per event
 * category, with no amounts and no entity names (goal/commitment/account/
 * bill names). Matches the Spec Phase 0.3 example:
 *
 *   Detailed:  "₹20,000 added to Emergency Fund."
 *   Private:   "Goal contribution recorded."
 *
 * These are not just the detailed messages minus the numbers -- they are
 * deliberately short, so the recipient knows a thing happened and can
 * open Spenmate to read details, but no sensitive financial content is
 * exposed in a notification shade or Telegram chat preview.
 *
 * `telegramBody` is intentionally identical to `body` here -- there is
 * nothing extra to say in Telegram when the point is to say less.
 */
function composePrivateMessage(eventType: NotificationEventType, context: Record<string, unknown> = {}): NotificationMessage {
  switch (eventType) {
    // ---- Budget ----
    case "BUDGET_50":
    case "BUDGET_80":
    case "BUDGET_90":
    case "BUDGET_100":
    case "BUDGET_OVER":
      return { title: "Budget update", body: "There's an update on one of your budgets." };

    // ---- Balance ----
    case "BALANCE_LOW":
    case "BALANCE_ZERO":
    case "BALANCE_NEGATIVE":
      return { title: "Account balance alert", body: "One of your accounts needs attention." };

    // ---- Credit utilization ----
    case "CREDIT_50":
    case "CREDIT_80":
    case "CREDIT_90":
    case "CREDIT_100":
      return { title: "Credit utilization alert", body: "A credit card is approaching its limit." };

    // ---- Goal ---- (entity name shown in privacy mode; amounts hidden)
    case "GOAL_CONTRIBUTION": {
      const gName = context.goalName as string | undefined;
      return gName
        ? { title: `${gName} contribution recorded`, body: `A contribution was added to ${gName}.` }
        : { title: "Goal contribution recorded", body: "A contribution was added to a goal." };
    }
    case "GOAL_25":
    case "GOAL_50":
    case "GOAL_75":
    case "GOAL_90": {
      const gName = context.goalName as string | undefined;
      return gName
        ? { title: `${gName} progress`, body: `${gName} made progress. Open Spenmate to see how far you've come.` }
        : { title: "Goal progress", body: "One of your goals made progress." };
    }
    case "GOAL_COMPLETED": {
      const gName = context.goalName as string | undefined;
      return gName
        ? { title: `${gName} complete`, body: `You reached your target for ${gName}.` }
        : { title: "Goal complete", body: "One of your goals reached its target." };
    }
    case "GOAL_PLAN_UPCOMING":
    case "GOAL_PLAN_DUE": {
      const gName = context.goalName as string | undefined;
      return gName
        ? { title: `${gName} contribution coming up`, body: `A planned contribution to ${gName} is due.` }
        : { title: "Goal contribution reminder", body: "A planned goal contribution is coming up." };
    }
    case "GOAL_PLAN_MISSED": {
      const gName = context.goalName as string | undefined;
      return gName
        ? { title: `${gName} contribution overdue`, body: `A planned contribution to ${gName} is overdue.` }
        : { title: "Goal contribution overdue", body: "A planned goal contribution is overdue." };
    }

    // ---- Bills ---- (entity name shown in privacy mode; amounts hidden)
    case "BILL_7_DAYS":
    case "BILL_3_DAYS":
    case "BILL_1_DAY":
    case "BILL_DUE_TODAY": {
      const bName = context.billName as string | undefined;
      return bName
        ? { title: `${bName} coming up`, body: `${bName} is due soon. Open Spenmate to record the payment.` }
        : { title: "Bill reminder", body: "An upcoming bill is on the way." };
    }
    case "BILL_OVERDUE": {
      const bName = context.billName as string | undefined;
      return bName
        ? { title: `${bName} may be overdue`, body: `${bName} was expected and hasn't been recorded yet.` }
        : { title: "Bill may be overdue", body: "A bill was expected and hasn't been recorded." };
    }
    case "BILL_AMOUNT_CHANGED": {
      const bName = context.billName as string | undefined;
      return bName
        ? { title: `${bName} amount updated`, body: `The expected amount for ${bName} changed.` }
        : { title: "Bill updated", body: "The expected amount on a bill changed." };
    }

    // ---- Commitments ---- (entity name shown in privacy mode; amounts hidden)
    case "COMMITMENT_7_DAYS":
    case "COMMITMENT_3_DAYS":
    case "COMMITMENT_1_DAY":
    case "COMMITMENT_DUE_TODAY": {
      const cName = context.commitmentName as string | undefined;
      return cName
        ? { title: `${cName} coming up`, body: `${cName} is due soon. Open Spenmate for details.` }
        : { title: "Commitment reminder", body: "An upcoming commitment is on the way." };
    }
    case "COMMITMENT_OVERDUE": {
      const cName = context.commitmentName as string | undefined;
      return cName
        ? { title: `${cName} is overdue`, body: `${cName} is overdue. Open Spenmate to record it.` }
        : { title: "Commitment overdue", body: "A commitment is overdue." };
    }
    case "COMMITMENT_SHORTFALL": {
      const cName = context.commitmentName as string | undefined;
      return cName
        ? { title: `${cName} needs more saved`, body: `${cName} still needs funding. Open Spenmate to review.` }
        : { title: "Commitment needs more saved", body: "A commitment still needs funding." };
    }
    case "COMMITMENT_AUTO_PAID": {
      const cName = context.commitmentName as string | undefined;
      return cName
        ? { title: `${cName} payment recorded`, body: `${cName} was automatically recorded.` }
        : { title: "Commitment payment recorded", body: "A commitment payment was auto-recorded." };
    }
    case "COMMITMENT_AUTO_PAY_FAILED": {
      const cName = context.commitmentName as string | undefined;
      return cName
        ? { title: `${cName} auto-record failed`, body: `${cName} payment could not be recorded automatically.` }
        : { title: "Commitment auto-record failed", body: "A commitment payment could not be recorded automatically." };
    }
    case "COMMITMENT_AUTO_PROTECTED": {
      const cName = context.commitmentName as string | undefined;
      return cName
        ? { title: `${cName} funds protected`, body: `Funds were automatically protected for ${cName}.` }
        : { title: "Commitment funds protected", body: "Spenmate automatically protected funds for a commitment." };
    }
    case "COMMITMENT_PREPARATION": {
      const cName = context.commitmentName as string | undefined;
      return cName
        ? { title: `Time to save for ${cName}`, body: `${cName} is coming up. Set aside funds now.` }
        : { title: "Commitment preparation reminder", body: "Time to set aside funds for an upcoming commitment." };
    }

    // ---- Credit card billing ----
    case "CC_STATEMENT_7_DAYS":
    case "CC_STATEMENT_TODAY":
      return { title: "Credit card statement update", body: "A credit card statement is being generated." };
    case "CC_PAYMENT_7_DAYS":
    case "CC_PAYMENT_3_DAYS":
    case "CC_PAYMENT_1_DAY":
    case "CC_PAYMENT_TODAY":
      return { title: "Credit card payment reminder", body: "A credit card payment is coming up." };
    case "CC_PAYMENT_OVERDUE":
      return { title: "Credit card payment overdue", body: "A credit card payment is overdue." };

    // ---- Plan items ----
    case "PLAN_ITEM_7_DAYS":
    case "PLAN_ITEM_3_DAYS":
    case "PLAN_ITEM_1_DAY":
    case "PLAN_ITEM_DUE_TODAY":
      return { title: "Plan item reminder", body: "A planned item is coming up." };
    case "PLAN_ITEM_OVERDUE":
      return { title: "Plan item may be overdue", body: "A planned item was expected and hasn't been recorded." };

    // ---- Plan budget ----
    case "PLAN_BUDGET_80":
    case "PLAN_BUDGET_OVER":
      return { title: "Plan budget update", body: "There's an update on one of your plan budgets." };
    case "PLAN_COMPLETED":
      return { title: "Plan complete", body: "You completed one of your plans." };

    // ---- Transactions ----
    case "TRANSACTION_LARGE":
      return { title: "Large transaction recorded", body: "A transaction worth reviewing was added." };
    case "TRANSACTION_UNUSUAL":
      return { title: "Unusual transaction", body: "A transaction outside your normal patterns was recorded." };

    // ---- Vehicle events ----
    case "VEHICLE_MAINTENANCE_DUE":
      return { title: "Maintenance due", body: "A scheduled service is coming up for one of your vehicles." };
    case "VEHICLE_MAINTENANCE_OVERDUE":
      return { title: "Maintenance overdue", body: "A service item is past due on one of your vehicles." };
    case "VEHICLE_ODOMETER_DUE":
      return { title: "Service due by mileage", body: "A scheduled service is coming up based on odometer reading." };
    case "VEHICLE_ODOMETER_OVERDUE":
      return { title: "Service overdue by mileage", body: "A service item is past its odometer threshold on one of your vehicles." };
    case "VEHICLE_DOCUMENT_EXPIRING_30":
      return { title: "Document expiring soon", body: "A vehicle document is expiring soon." };
    case "VEHICLE_DOCUMENT_EXPIRING_7":
      return { title: "Document expiring this week", body: "A vehicle document expires this week." };
    case "VEHICLE_DOCUMENT_EXPIRING_1":
      return { title: "Document expires tomorrow", body: "A vehicle document expires tomorrow." };
    case "VEHICLE_DOCUMENT_EXPIRED":
      return { title: "Document expired", body: "A vehicle document has expired." };
    case "VEHICLE_FUEL_LOGGED":
      return { title: "Fuel entry logged", body: "A fuel entry was recorded for one of your vehicles." };

    // ---- Summaries ----
    case "DAILY_SUMMARY":
      return { title: "Your daily summary", body: "Your daily summary is ready in Spenmate." };
    case "WEEKLY_SUMMARY":
      return { title: "Your weekly summary", body: "Your weekly summary is ready in Spenmate." };
    case "MONTHLY_SUMMARY":
      return { title: "Your monthly summary", body: "Your monthly summary is ready in Spenmate." };

    // ---- Security / integration events: never reach here (bypassed by
    // ---- isFinanciallySensitiveEvent). Fall through to a safe default
    // ---- so a future financial event forgetting its branch degrades
    // ---- safely instead of leaking context.
    default:
      return { title: "Spenmate update", body: "Something worth knowing happened in your account." };
  }
}

function composeCore(
  eventType: NotificationEventType,
  context: Record<string, unknown>,
): NotificationMessage {
  const c = context;
  const currency = (c.currency as string) ?? "INR";

  switch (eventType) {
    // ---- Budget alerts ----
    case "BUDGET_50": {
      const { budgetName, spentMinor, limitMinor, daysLeft } = c as {
        budgetName: string; spentMinor: number; limitMinor: number; daysLeft: number;
      };
      return {
        title: `${budgetName} budget at halfway`,
        body: `You've used ${fmt(spentMinor, currency)} of your ${fmt(limitMinor, currency)} ${budgetName} budget, with ${daysLeft} day${daysLeft === 1 ? "" : "s"} left this month.`,
        telegramBody: `💸 <b>${escapeHtml(budgetName)} budget at halfway</b>\n\nSpent: ${fmt(spentMinor, currency)} of ${fmt(limitMinor, currency)}\nDays left this month: ${daysLeft}\n\n<a href="https://spencare.vercel.app/cash-flow">View budgets</a>`,
      };
    }
    case "BUDGET_80": {
      const { budgetName, spentMinor, limitMinor, daysLeft } = c as {
        budgetName: string; spentMinor: number; limitMinor: number; daysLeft: number;
      };
      return {
        title: `${budgetName} budget getting close`,
        body: `You've used ${fmt(spentMinor, currency)} of your ${fmt(limitMinor, currency)} ${budgetName} budget. ${daysLeft} day${daysLeft === 1 ? "" : "s"} left.`,
        emailSubject: `${budgetName} budget — ${fmt(spentMinor, currency)} of ${fmt(limitMinor, currency)} used`,
        slackBody: `*Budget:* ${budgetName}\n*Spent:* ${fmt(spentMinor, currency)} of ${fmt(limitMinor, currency)}\n*Days left:* ${daysLeft}`,
        telegramBody: `💸 <b>${escapeHtml(budgetName)} budget getting close</b>\n\nSpent: ${fmt(spentMinor, currency)} of ${fmt(limitMinor, currency)}\nDays left: ${daysLeft}\n\n<a href="https://spencare.vercel.app/cash-flow">View budgets</a>`,
      };
    }
    case "BUDGET_90": {
      const { budgetName, remainingMinor, daysLeft } = c as {
        budgetName: string; remainingMinor: number; daysLeft: number;
      };
      return {
        title: `${budgetName} budget almost gone`,
        body: `Only ${fmt(remainingMinor, currency)} left in your ${budgetName} budget, and you still have ${daysLeft} day${daysLeft === 1 ? "" : "s"} to go.`,
        emailSubject: `${budgetName} budget almost gone — ${fmt(remainingMinor, currency)} left`,
        telegramBody: `💸 <b>${escapeHtml(budgetName)} budget almost gone</b>\n\nRemaining: ${fmt(remainingMinor, currency)}\nDays left: ${daysLeft}\n\n<a href="https://spencare.vercel.app/cash-flow">View budgets</a>`,
      };
    }
    case "BUDGET_100": {
      const { budgetName, daysLeft } = c as { budgetName: string; daysLeft: number };
      return {
        title: `${budgetName} budget reached`,
        body: `You've hit your ${budgetName} budget limit. ${daysLeft} day${daysLeft === 1 ? "" : "s"} remaining this month.`,
        emailSubject: `${budgetName} budget limit reached`,
        telegramBody: `💸 <b>${escapeHtml(budgetName)} budget reached</b>\n\nYou've hit the limit with ${daysLeft} day${daysLeft === 1 ? "" : "s"} left this month.\n\n<a href="https://spencare.vercel.app/cash-flow">View budgets</a>`,
      };
    }
    case "BUDGET_OVER": {
      const { budgetName, overByMinor } = c as { budgetName: string; overByMinor: number };
      return {
        title: `${budgetName} budget exceeded`,
        body: `Your ${budgetName} spending is ${fmt(overByMinor, currency)} over the limit this month.`,
        emailSubject: `${budgetName} budget exceeded — ${fmt(overByMinor, currency)} over`,
        slackBody: `*Budget:* ${budgetName}\n*Over by:* ${fmt(overByMinor, currency)}`,
        telegramBody: `💸 <b>${escapeHtml(budgetName)} budget exceeded</b>\n\nOver by: ${fmt(overByMinor, currency)}\n\n<a href="https://spencare.vercel.app/cash-flow">View budgets</a>`,
      };
    }

    // ---- Balance alerts ----
    case "BALANCE_LOW": {
      const { accountName, balanceMinor } = c as { accountName: string; balanceMinor: number };
      return {
        title: `${accountName} balance is low`,
        body: `Your ${accountName} balance is down to ${fmt(balanceMinor, currency)}.`,
        emailSubject: `${accountName} balance low — ${fmt(balanceMinor, currency)} remaining`,
        slackBody: `*Account:* ${accountName}\n*Balance:* ${fmt(balanceMinor, currency)}`,
        telegramBody: `🏦 <b>${escapeHtml(accountName)} balance is low</b>\n\nCurrent balance: ${fmt(balanceMinor, currency)}\n\n<a href="https://spencare.vercel.app/home">View account</a>`,
      };
    }
    case "BALANCE_ZERO": {
      const { accountName } = c as { accountName: string };
      return {
        title: `${accountName} is at zero`,
        body: `Your ${accountName} account has reached zero. Any upcoming transactions may not go through.`,
        emailSubject: `${accountName} balance is zero`,
        telegramBody: `🏦 <b>${escapeHtml(accountName)} is at zero</b>\n\nYour account has no funds. Upcoming transactions may not go through.\n\n<a href="https://spencare.vercel.app/home">View account</a>`,
      };
    }
    case "BALANCE_NEGATIVE": {
      const { accountName, balanceMinor } = c as { accountName: string; balanceMinor: number };
      return {
        title: `${accountName} balance is negative`,
        body: `Your ${accountName} account is ${fmt(Math.abs(balanceMinor), currency)} in the negative.`,
        emailSubject: `${accountName} balance is negative`,
        slackBody: `*Account:* ${accountName}\n*Balance:* −${fmt(Math.abs(balanceMinor), currency)}`,
        telegramBody: `🚨 <b>${escapeHtml(accountName)} balance is negative</b>\n\nBalance: −${fmt(Math.abs(balanceMinor), currency)}\n\n<a href="https://spencare.vercel.app/home">View account</a>`,
      };
    }

    // ---- Credit utilization ----
    case "CREDIT_50": {
      const { accountName, utilizationPct, usedMinor, limitMinor } = c as {
        accountName: string; utilizationPct: number; usedMinor: number; limitMinor: number;
      };
      return {
        title: `${accountName} at ${utilizationPct}% utilization`,
        body: `You've used ${fmt(usedMinor, currency)} of your ${fmt(limitMinor, currency)} ${accountName} limit.`,
        telegramBody: `💳 <b>${escapeHtml(accountName)} at ${utilizationPct}% utilization</b>\n\nUsed: ${fmt(usedMinor, currency)} of ${fmt(limitMinor, currency)}\n\n<a href="https://spencare.vercel.app/home">View card</a>`,
      };
    }
    case "CREDIT_80": {
      const { accountName, utilizationPct, remainingMinor } = c as {
        accountName: string; utilizationPct: number; remainingMinor: number;
      };
      return {
        title: `${accountName} credit getting tight`,
        body: `${accountName} is at ${utilizationPct}% utilization. ${fmt(remainingMinor, currency)} remaining.`,
        telegramBody: `💳 <b>${escapeHtml(accountName)} credit getting tight</b>\n\nUtilization: ${utilizationPct}%\nRemaining: ${fmt(remainingMinor, currency)}\n\n<a href="https://spencare.vercel.app/home">View card</a>`,
      };
    }
    case "CREDIT_90": {
      const { accountName, utilizationPct, remainingMinor } = c as {
        accountName: string; utilizationPct: number; remainingMinor: number;
      };
      return {
        title: `${accountName} almost at limit`,
        body: `${accountName} is ${utilizationPct}% used. Only ${fmt(remainingMinor, currency)} left on the card.`,
        telegramBody: `💳 <b>${escapeHtml(accountName)} almost at limit</b>\n\nUtilization: ${utilizationPct}%\nRemaining: ${fmt(remainingMinor, currency)}\n\n<a href="https://spencare.vercel.app/home">View card</a>`,
      };
    }
    case "CREDIT_100": {
      const { accountName } = c as { accountName: string };
      return {
        title: `${accountName} credit limit reached`,
        body: `Your ${accountName} card has hit its credit limit.`,
        telegramBody: `🚨 <b>${escapeHtml(accountName)} credit limit reached</b>\n\nYour card is at 100% utilization.\n\n<a href="https://spencare.vercel.app/home">View card</a>`,
      };
    }

    // ---- Goal events ----
    case "GOAL_CONTRIBUTION": {
      const { goalName, contributionMinor, progressPct } = c as {
        goalName: string; contributionMinor: number; progressPct: number;
      };
      return {
        title: `${goalName} progress`,
        body: `${fmt(contributionMinor, currency)} added to ${goalName}. You're now ${progressPct}% of the way there.`,
        emailSubject: `${goalName} — contribution recorded`,
        slackBody: `*Goal:* ${goalName}\n*Added:* ${fmt(contributionMinor, currency)}\n*Progress:* ${progressPct}%`,
        telegramBody: `🎯 <b>${escapeHtml(goalName)} progress</b>\n\nAdded: ${fmt(contributionMinor, currency)}\nProgress: ${progressPct}%\n\n<a href="https://spencare.vercel.app/goals">View goals</a>`,
      };
    }
    case "GOAL_25": {
      const { goalName, savedMinor, targetMinor } = c as {
        goalName: string; savedMinor: number; targetMinor: number;
      };
      return {
        title: `${goalName} at 25%`,
        body: `${fmt(savedMinor, currency)} saved toward ${goalName}. ${fmt(targetMinor - savedMinor, currency)} to go.`,
        telegramBody: `🎯 <b>${escapeHtml(goalName)} at 25%</b>\n\nSaved: ${fmt(savedMinor, currency)}\nRemaining: ${fmt(targetMinor - savedMinor, currency)}\n\n<a href="https://spencare.vercel.app/goals">View goals</a>`,
      };
    }
    case "GOAL_50": {
      const { goalName, savedMinor, targetMinor } = c as {
        goalName: string; savedMinor: number; targetMinor: number;
      };
      return {
        title: `Halfway to ${goalName}`,
        body: `You're at the halfway point for ${goalName}. ${fmt(targetMinor - savedMinor, currency)} left to reach the target.`,
        telegramBody: `🎯 <b>Halfway to ${escapeHtml(goalName)}</b>\n\nSaved: ${fmt(savedMinor, currency)}\nRemaining: ${fmt(targetMinor - savedMinor, currency)}\n\n<a href="https://spencare.vercel.app/goals">View goals</a>`,
      };
    }
    case "GOAL_75": {
      const { goalName, savedMinor, targetMinor } = c as {
        goalName: string; savedMinor: number; targetMinor: number;
      };
      return {
        title: `${goalName} at 75%`,
        body: `Three quarters of the way to ${goalName}. ${fmt(targetMinor - savedMinor, currency)} remaining.`,
        telegramBody: `🎯 <b>${escapeHtml(goalName)} at 75%</b>\n\nThree quarters of the way there.\nRemaining: ${fmt(targetMinor - savedMinor, currency)}\n\n<a href="https://spencare.vercel.app/goals">View goals</a>`,
      };
    }
    case "GOAL_90": {
      const { goalName, remainingMinor } = c as { goalName: string; remainingMinor: number };
      return {
        title: `${goalName} is almost there`,
        body: `Only ${fmt(remainingMinor, currency)} more and ${goalName} is complete.`,
        telegramBody: `🎯 <b>${escapeHtml(goalName)} is almost there</b>\n\nJust ${fmt(remainingMinor, currency)} to go.\n\n<a href="https://spencare.vercel.app/goals">View goals</a>`,
      };
    }
    case "GOAL_COMPLETED": {
      const { goalName, targetMinor } = c as { goalName: string; targetMinor: number };
      return {
        title: `${goalName} complete`,
        body: `You made it. ${goalName} has reached its ${fmt(targetMinor, currency)} target.`,
        emailSubject: `${goalName} complete — goal reached`,
        slackBody: `*Goal:* ${goalName}\n*Target:* ${fmt(targetMinor, currency)}\n*Status:* Complete ✓`,
        telegramBody: `🎯 <b>${escapeHtml(goalName)} complete</b>\n\nYou made it. ${fmt(targetMinor, currency)} target reached.\n\n<a href="https://spencare.vercel.app/goals">View goals</a>`,
      };
    }

    // ---- Goal contribution plan reminders ----
    case "GOAL_PLAN_UPCOMING": {
      const { goalName, amountMinor, frequencyLabel } = c as {
        goalName: string; amountMinor: number; frequencyLabel: string;
      };
      return {
        title: `${goalName} contribution coming up`,
        body: `Your ${frequencyLabel.toLowerCase()} ${fmt(amountMinor, currency)} contribution for ${goalName} is due in 3 days. Head to Goals to record it.`,
        telegramBody: `🎯 <b>${escapeHtml(goalName)} contribution coming up</b>\n\nAmount: ${fmt(amountMinor, currency)} (${frequencyLabel.toLowerCase()})\nDue in 3 days\n\n<a href="https://spencare.vercel.app/goals">Record contribution</a>`,
      };
    }
    case "GOAL_PLAN_DUE": {
      const { goalName, amountMinor } = c as { goalName: string; amountMinor: number };
      return {
        title: `Time to save for ${goalName}`,
        body: `Today's the day for your ${fmt(amountMinor, currency)} contribution to ${goalName}. Record it in Goals when you're ready.`,
        telegramBody: `🎯 <b>Time to save for ${escapeHtml(goalName)}</b>\n\nContribution due today: ${fmt(amountMinor, currency)}\n\n<a href="https://spencare.vercel.app/goals">Record contribution</a>`,
      };
    }
    case "GOAL_PLAN_MISSED": {
      const { goalName, amountMinor, daysOverdue } = c as {
        goalName: string; amountMinor: number; daysOverdue: number;
      };
      return {
        title: `${goalName} contribution is overdue`,
        body: `Your planned ${fmt(amountMinor, currency)} contribution for ${goalName} is ${daysOverdue} day${daysOverdue === 1 ? "" : "s"} overdue. You can still record it whenever you're ready.`,
        telegramBody: `🎯 <b>${escapeHtml(goalName)} contribution is overdue</b>\n\nAmount: ${fmt(amountMinor, currency)}\nOverdue by: ${daysOverdue} day${daysOverdue === 1 ? "" : "s"}\n\n<a href="https://spencare.vercel.app/goals">Record contribution</a>`,
      };
    }

    // ---- Bill reminders ----
    case "BILL_7_DAYS": {
      const { billName, expectedAmountMinor } = c as { billName: string; expectedAmountMinor: number | null };
      const amountPart = expectedAmountMinor ? ` (${fmt(expectedAmountMinor, currency)})` : "";
      const tgAmount = expectedAmountMinor ? `\nAmount: ${fmt(expectedAmountMinor, currency)}` : "";
      return {
        title: `${billName} due in 7 days`,
        body: `Your ${billName} payment${amountPart} is expected next week.`,
        telegramBody: `📋 <b>${escapeHtml(billName)} due in 7 days</b>${tgAmount}\n\n<a href="https://spencare.vercel.app/cash-flow">View bills</a>`,
      };
    }
    case "BILL_3_DAYS": {
      const { billName, expectedAmountMinor } = c as { billName: string; expectedAmountMinor: number | null };
      const amountPart = expectedAmountMinor ? ` of ${fmt(expectedAmountMinor, currency)}` : "";
      const tgAmount = expectedAmountMinor ? `\nAmount: ${fmt(expectedAmountMinor, currency)}` : "";
      return {
        title: `${billName} due in 3 days`,
        body: `Your ${billName} payment${amountPart} is expected in 3 days.`,
        telegramBody: `📋 <b>${escapeHtml(billName)} due in 3 days</b>${tgAmount}\n\n<a href="https://spencare.vercel.app/cash-flow">View bills</a>`,
      };
    }
    case "BILL_1_DAY": {
      const { billName, expectedAmountMinor } = c as { billName: string; expectedAmountMinor: number | null };
      const amountPart = expectedAmountMinor ? ` of ${fmt(expectedAmountMinor, currency)}` : "";
      const tgAmount = expectedAmountMinor ? `\nAmount: ${fmt(expectedAmountMinor, currency)}` : "";
      const emailAmountPart = expectedAmountMinor ? ` — ${fmt(expectedAmountMinor, currency)}` : "";
      return {
        title: `${billName} due tomorrow`,
        body: `Your ${billName} payment${amountPart} is expected tomorrow.`,
        emailSubject: `${billName} due tomorrow${emailAmountPart}`,
        slackBody: `*Bill:* ${billName}${expectedAmountMinor ? `\n*Amount:* ${fmt(expectedAmountMinor, currency)}` : ""}\n*Due:* Tomorrow`,
        telegramBody: `📋 <b>${escapeHtml(billName)} due tomorrow</b>${tgAmount}\n\n<a href="https://spencare.vercel.app/cash-flow">View bills</a>`,
      };
    }
    case "BILL_DUE_TODAY": {
      const { billName, expectedAmountMinor } = c as { billName: string; expectedAmountMinor: number | null };
      const amountPart = expectedAmountMinor ? ` of ${fmt(expectedAmountMinor, currency)}` : "";
      const tgAmount = expectedAmountMinor ? `\nAmount: ${fmt(expectedAmountMinor, currency)}` : "";
      const emailAmountPart = expectedAmountMinor ? ` — ${fmt(expectedAmountMinor, currency)}` : "";
      return {
        title: `${billName} due today`,
        body: `Your ${billName} payment${amountPart} is expected today.`,
        emailSubject: `${billName} due today${emailAmountPart}`,
        slackBody: `*Bill:* ${billName}${expectedAmountMinor ? `\n*Amount:* ${fmt(expectedAmountMinor, currency)}` : ""}\n*Due:* Today`,
        telegramBody: `📋 <b>${escapeHtml(billName)} due today</b>${tgAmount}\n\n<a href="https://spencare.vercel.app/cash-flow">Record payment</a>`,
      };
    }
    case "BILL_OVERDUE": {
      const { billName, daysPast } = c as { billName: string; daysPast: number };
      return {
        title: `${billName} may be overdue`,
        body: `${billName} was expected ${daysPast} day${daysPast === 1 ? "" : "s"} ago and hasn't been recorded yet.`,
        emailSubject: `${billName} may be overdue`,
        telegramBody: `📋 <b>${escapeHtml(billName)} may be overdue</b>\n\nExpected ${daysPast} day${daysPast === 1 ? "" : "s"} ago and not yet recorded.\n\n<a href="https://spencare.vercel.app/cash-flow">View bills</a>`,
      };
    }
    case "BILL_AMOUNT_CHANGED": {
      const { billName, oldAmountMinor, newAmountMinor } = c as {
        billName: string; oldAmountMinor: number; newAmountMinor: number;
      };
      return {
        title: `${billName} amount updated`,
        body: `${billName} was updated from ${fmt(oldAmountMinor, currency)} to ${fmt(newAmountMinor, currency)}.`,
        telegramBody: `📋 <b>${escapeHtml(billName)} amount updated</b>\n\nWas: ${fmt(oldAmountMinor, currency)}\nNow: ${fmt(newAmountMinor, currency)}\n\n<a href="https://spencare.vercel.app/cash-flow">View bills</a>`,
      };
    }

    // ---- Planned commitment reminders ----
    case "COMMITMENT_7_DAYS": {
      const { commitmentName, amountMinor, reservedMinor } = c as {
        commitmentName: string; amountMinor: number; reservedMinor: number;
      };
      const shortfall = amountMinor - reservedMinor;
      const shortfallPart = shortfall > 0 ? ` ${fmt(shortfall, currency)} still needs to be set aside.` : " You're fully reserved.";
      const tgStatus = shortfall > 0 ? `Still needed: ${fmt(shortfall, currency)}` : "Fully reserved ✓";
      return {
        title: `${commitmentName} due in 7 days`,
        body: `${fmt(amountMinor, currency)} due next week.${shortfallPart}`,
        telegramBody: `🔔 <b>${escapeHtml(commitmentName)} due in 7 days</b>\n\nAmount: ${fmt(amountMinor, currency)}\n${tgStatus}\n\n<a href="https://spencare.vercel.app/cash-flow/upcoming">View commitments</a>`,
      };
    }
    case "COMMITMENT_3_DAYS": {
      const { commitmentName, amountMinor, reservedMinor } = c as {
        commitmentName: string; amountMinor: number; reservedMinor: number;
      };
      const shortfall = amountMinor - reservedMinor;
      const shortfallPart = shortfall > 0 ? ` ${fmt(shortfall, currency)} still needed.` : " You're covered.";
      const tgStatus = shortfall > 0 ? `Still needed: ${fmt(shortfall, currency)}` : "You're covered ✓";
      return {
        title: `${commitmentName} due in 3 days`,
        body: `${fmt(amountMinor, currency)} due in 3 days.${shortfallPart}`,
        telegramBody: `🔔 <b>${escapeHtml(commitmentName)} due in 3 days</b>\n\nAmount: ${fmt(amountMinor, currency)}\n${tgStatus}\n\n<a href="https://spencare.vercel.app/cash-flow/upcoming">View commitments</a>`,
      };
    }
    case "COMMITMENT_1_DAY": {
      const { commitmentName, amountMinor, reservedMinor } = c as {
        commitmentName: string; amountMinor: number; reservedMinor: number;
      };
      const shortfall = amountMinor - reservedMinor;
      const shortfallPart = shortfall > 0 ? ` ${fmt(shortfall, currency)} still needed.` : " You're covered.";
      const tgStatus = shortfall > 0 ? `Still needed: ${fmt(shortfall, currency)}` : "You're covered ✓";
      return {
        title: `${commitmentName} due tomorrow`,
        body: `${fmt(amountMinor, currency)} due tomorrow.${shortfallPart}`,
        emailSubject: `${commitmentName} due tomorrow — ${fmt(amountMinor, currency)}`,
        slackBody: `*Commitment:* ${commitmentName}\n*Amount:* ${fmt(amountMinor, currency)}\n*Due:* Tomorrow`,
        telegramBody: `🔔 <b>${escapeHtml(commitmentName)} due tomorrow</b>\n\nAmount: ${fmt(amountMinor, currency)}\n${tgStatus}\n\n<a href="https://spencare.vercel.app/cash-flow/upcoming">View commitments</a>`,
      };
    }
    case "COMMITMENT_DUE_TODAY": {
      const { commitmentName, amountMinor } = c as { commitmentName: string; amountMinor: number };
      return {
        title: `${commitmentName} due today`,
        body: `Your ${commitmentName} payment of ${fmt(amountMinor, currency)} is due today.`,
        emailSubject: `${commitmentName} due today — ${fmt(amountMinor, currency)}`,
        slackBody: `*Commitment:* ${commitmentName}\n*Amount:* ${fmt(amountMinor, currency)}\n*Due:* Today`,
        telegramBody: `🔔 <b>${escapeHtml(commitmentName)} due today</b>\n\nAmount: ${fmt(amountMinor, currency)}\n\n<a href="https://spencare.vercel.app/cash-flow/upcoming">Record payment</a>`,
      };
    }
    case "COMMITMENT_OVERDUE": {
      const { commitmentName, daysPast } = c as { commitmentName: string; daysPast: number };
      return {
        title: `${commitmentName} is overdue`,
        body: `${commitmentName} was due ${daysPast} day${daysPast === 1 ? "" : "s"} ago and hasn't been recorded as paid yet.`,
        emailSubject: `${commitmentName} payment is overdue`,
        telegramBody: `🔔 <b>${escapeHtml(commitmentName)} is overdue</b>\n\nDue ${daysPast} day${daysPast === 1 ? "" : "s"} ago and not yet recorded.\n\n<a href="https://spencare.vercel.app/cash-flow/upcoming">View commitments</a>`,
      };
    }
    case "COMMITMENT_SHORTFALL": {
      const { commitmentName, amountMinor, reservedMinor, dueDateIso } = c as {
        commitmentName: string; amountMinor: number; reservedMinor: number; dueDateIso: string;
      };
      const shortfall = amountMinor - reservedMinor;
      const due = new Date(dueDateIso + "T00:00:00Z");
      const daysLeft = Math.ceil((due.getTime() - Date.now()) / 86400000);
      return {
        title: `${commitmentName} needs more saved`,
        body: `${fmt(shortfall, currency)} still needed for ${commitmentName}, due in ${daysLeft} day${daysLeft === 1 ? "" : "s"}.`,
        emailSubject: `${commitmentName} needs more saved`,
        telegramBody: `🔔 <b>${escapeHtml(commitmentName)} needs more saved</b>\n\nShortfall: ${fmt(shortfall, currency)}\nDue in: ${daysLeft} day${daysLeft === 1 ? "" : "s"}\n\n<a href="https://spencare.vercel.app/cash-flow/upcoming">View commitments</a>`,
      };
    }

    // ---- Commitment automation results ----
    case "COMMITMENT_AUTO_PAID": {
      const { commitmentName, amountMinor, accountName, nextDueDateIso } = c as {
        commitmentName: string; amountMinor: number; accountName: string; nextDueDateIso: string | null;
      };
      const nextPart = nextDueDateIso
        ? ` Next payment: ${new Date(nextDueDateIso + "T00:00:00Z").toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" })}.`
        : "";
      const tgNextPart = nextDueDateIso
        ? `\nNext payment: ${new Date(nextDueDateIso + "T00:00:00Z").toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" })}`
        : "";
      return {
        title: `${commitmentName} payment recorded automatically`,
        body: `${fmt(amountMinor, currency)} was recorded via ${accountName}.${nextPart}`,
        telegramBody: `🔔 <b>${escapeHtml(commitmentName)} payment recorded</b>\n\nAmount: ${fmt(amountMinor, currency)}\nAccount: ${escapeHtml(accountName)}${tgNextPart}\n\n<a href="https://spencare.vercel.app/cash-flow/upcoming">View commitments</a>`,
      };
    }
    case "COMMITMENT_AUTO_PAY_FAILED": {
      const { commitmentName, amountMinor, reason } = c as {
        commitmentName: string; amountMinor: number; reason: string;
      };
      return {
        title: `${commitmentName} auto-record could not complete`,
        body: `The ${fmt(amountMinor, currency)} payment for ${commitmentName} could not be recorded automatically. ${reason}`,
        telegramBody: `🔔 <b>${escapeHtml(commitmentName)} auto-record failed</b>\n\nAmount: ${fmt(amountMinor, currency)}\nReason: ${escapeHtml(reason)}\n\n<a href="https://spencare.vercel.app/cash-flow/upcoming">View commitments</a>`,
      };
    }
    case "COMMITMENT_AUTO_PROTECTED": {
      const { commitmentName, protectedMinor, totalMinor } = c as {
        commitmentName: string; protectedMinor: number; totalMinor: number;
      };
      return {
        title: `${fmt(protectedMinor, currency)} protected for ${commitmentName}`,
        body: `Spenmate automatically protected ${fmt(protectedMinor, currency)} for ${commitmentName}. Total protected: ${fmt(Math.min(totalMinor, protectedMinor), currency)} of ${fmt(totalMinor, currency)}.`,
        telegramBody: `🔔 <b>Funds protected for ${escapeHtml(commitmentName)}</b>\n\nProtected: ${fmt(protectedMinor, currency)}\nTotal: ${fmt(totalMinor, currency)}\n\n<a href="https://spencare.vercel.app/cash-flow/upcoming">View commitments</a>`,
      };
    }
    case "COMMITMENT_PREPARATION": {
      const { commitmentName, savingAmountMinor, nextPaymentDateIso } = c as {
        commitmentName: string; savingAmountMinor: number; nextPaymentDateIso: string;
      };
      const payDate = new Date(nextPaymentDateIso + "T00:00:00Z");
      const payLabel = payDate.toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
      return {
        title: `Time to set aside money for ${commitmentName}`,
        body: `${fmt(savingAmountMinor, currency)} is planned for ${commitmentName} today. Payment is due ${payLabel}.`,
        telegramBody: `🔔 <b>Time to set aside money for ${escapeHtml(commitmentName)}</b>\n\nSave today: ${fmt(savingAmountMinor, currency)}\nPayment due: ${payLabel}\n\n<a href="https://spencare.vercel.app/cash-flow/upcoming">View commitments</a>`,
      };
    }

    // ---- Credit card billing reminders ----
    case "CC_STATEMENT_7_DAYS": {
      const { accountName } = c as { accountName: string };
      return {
        title: `${accountName} statement in 7 days`,
        body: `Your ${accountName} statement will be generated in 7 days. Make sure your recent spending is accounted for.`,
        telegramBody: `💳 <b>${escapeHtml(accountName)} statement in 7 days</b>\n\nMake sure your recent spending is accounted for.\n\n<a href="https://spencare.vercel.app/cash-flow">View transactions</a>`,
      };
    }
    case "CC_STATEMENT_TODAY": {
      const { accountName, usedMinor } = c as { accountName: string; usedMinor: number };
      return {
        title: `${accountName} statement generated today`,
        body: `Your ${accountName} statement is being cut today. Current outstanding: ${fmt(usedMinor, currency)}.`,
        telegramBody: `💳 <b>${escapeHtml(accountName)} statement today</b>\n\nOutstanding: ${fmt(usedMinor, currency)}\n\n<a href="https://spencare.vercel.app/cash-flow">View transactions</a>`,
      };
    }
    case "CC_PAYMENT_7_DAYS": {
      const { accountName, outstandingMinor } = c as { accountName: string; outstandingMinor: number };
      return {
        title: `${accountName} payment due in 7 days`,
        body: `Your ${accountName} credit card payment of ${fmt(outstandingMinor, currency)} is due next week.`,
        telegramBody: `💳 <b>${escapeHtml(accountName)} payment due in 7 days</b>\n\nAmount: ${fmt(outstandingMinor, currency)}\n\n<a href="https://spencare.vercel.app/cash-flow">View card</a>`,
      };
    }
    case "CC_PAYMENT_3_DAYS": {
      const { accountName, outstandingMinor } = c as { accountName: string; outstandingMinor: number };
      return {
        title: `${accountName} payment due in 3 days`,
        body: `${fmt(outstandingMinor, currency)} due on ${accountName} in 3 days. Make the payment to avoid interest.`,
        telegramBody: `💳 <b>${escapeHtml(accountName)} payment due in 3 days</b>\n\nAmount: ${fmt(outstandingMinor, currency)}\n\n<a href="https://spencare.vercel.app/cash-flow">View card</a>`,
      };
    }
    case "CC_PAYMENT_TODAY": {
      const { accountName, outstandingMinor } = c as { accountName: string; outstandingMinor: number };
      return {
        title: `${accountName} payment due today`,
        body: `Your ${accountName} credit card payment of ${fmt(outstandingMinor, currency)} is due today.`,
        emailSubject: `${accountName} payment due today — ${fmt(outstandingMinor, currency)}`,
        slackBody: `*Card:* ${accountName}\n*Amount:* ${fmt(outstandingMinor, currency)}\n*Due:* Today`,
        telegramBody: `💳 <b>${escapeHtml(accountName)} payment due today</b>\n\nAmount: ${fmt(outstandingMinor, currency)}\n\n<a href="https://spencare.vercel.app/cash-flow">Make payment</a>`,
      };
    }
    case "CC_PAYMENT_1_DAY": {
      const { accountName, outstandingMinor } = c as { accountName: string; outstandingMinor: number };
      return {
        title: `${accountName} payment due tomorrow`,
        body: `Your ${accountName} credit card payment of ${fmt(outstandingMinor, currency)} is due tomorrow.`,
        emailSubject: `${accountName} payment due tomorrow — ${fmt(outstandingMinor, currency)}`,
        telegramBody: `💳 <b>${escapeHtml(accountName)} payment due tomorrow</b>\n\nAmount: ${fmt(outstandingMinor, currency)}\n\n<a href="https://spencare.vercel.app/cash-flow">View card</a>`,
      };
    }
    case "CC_PAYMENT_OVERDUE": {
      const { accountName, outstandingMinor, daysOverdue } = c as { accountName: string; outstandingMinor: number; daysOverdue: number };
      return {
        title: `${accountName} payment overdue`,
        body: `Your ${accountName} credit card payment of ${fmt(outstandingMinor, currency)} is ${daysOverdue} day${daysOverdue === 1 ? "" : "s"} overdue.`,
        emailSubject: `${accountName} payment overdue — ${fmt(outstandingMinor, currency)}`,
        slackBody: `*Card:* ${accountName}\n*Amount:* ${fmt(outstandingMinor, currency)}\n*Overdue by:* ${daysOverdue} day${daysOverdue === 1 ? "" : "s"}`,
        telegramBody: `🚨 <b>${escapeHtml(accountName)} payment overdue</b>\n\nAmount: ${fmt(outstandingMinor, currency)}\nOverdue by: ${daysOverdue} day${daysOverdue === 1 ? "" : "s"}\n\n<a href="https://spencare.vercel.app/cash-flow">Make payment</a>`,
      };
    }

    // ---- Plan Item reminders ----
    case "PLAN_ITEM_7_DAYS": {
      const { planName, itemName, amountMinor, isCommitted } = c as {
        planName: string; itemName: string; amountMinor: number | null; isCommitted: boolean;
      };
      const amountPart = amountMinor ? ` of ${fmt(amountMinor, currency)}` : "";
      const statusWord = isCommitted ? "committed" : "planned";
      const tgAmount = amountMinor ? `\nAmount: ${fmt(amountMinor, currency)}` : "";
      return {
        title: `${itemName} due in 7 days`,
        body: `Your ${statusWord} ${planName} item${amountPart} is expected in 7 days.`,
        telegramBody: `📊 <b>${escapeHtml(itemName)} due in 7 days</b>\n\nPlan: ${escapeHtml(planName)}${tgAmount}\n\n<a href="https://spencare.vercel.app/cash-flow">View plan</a>`,
      };
    }
    case "PLAN_ITEM_3_DAYS": {
      const { planName, itemName, amountMinor, isCommitted } = c as {
        planName: string; itemName: string; amountMinor: number | null; isCommitted: boolean;
      };
      const amountPart = amountMinor ? ` of ${fmt(amountMinor, currency)}` : "";
      const statusWord = isCommitted ? "committed" : "planned";
      const tgAmount = amountMinor ? `\nAmount: ${fmt(amountMinor, currency)}` : "";
      return {
        title: `${itemName} due in 3 days`,
        body: `Your ${statusWord} ${planName} item${amountPart} is expected in 3 days.`,
        telegramBody: `📊 <b>${escapeHtml(itemName)} due in 3 days</b>\n\nPlan: ${escapeHtml(planName)}${tgAmount}\n\n<a href="https://spencare.vercel.app/cash-flow">View plan</a>`,
      };
    }
    case "PLAN_ITEM_1_DAY": {
      const { planName, itemName, amountMinor, isCommitted } = c as {
        planName: string; itemName: string; amountMinor: number | null; isCommitted: boolean;
      };
      const amountPart = amountMinor ? ` of ${fmt(amountMinor, currency)}` : "";
      const statusWord = isCommitted ? "committed" : "planned";
      const tgAmount = amountMinor ? `\nAmount: ${fmt(amountMinor, currency)}` : "";
      return {
        title: `${itemName} due tomorrow`,
        body: `Your ${statusWord} ${planName} item${amountPart} is expected tomorrow.`,
        telegramBody: `📊 <b>${escapeHtml(itemName)} due tomorrow</b>\n\nPlan: ${escapeHtml(planName)}${tgAmount}\n\n<a href="https://spencare.vercel.app/cash-flow">View plan</a>`,
      };
    }
    case "PLAN_ITEM_DUE_TODAY": {
      const { planName, itemName, amountMinor, isCommitted } = c as {
        planName: string; itemName: string; amountMinor: number | null; isCommitted: boolean;
      };
      const amountPart = amountMinor ? ` of ${fmt(amountMinor, currency)}` : "";
      const statusWord = isCommitted ? "committed" : "planned";
      const tgAmount = amountMinor ? `\nAmount: ${fmt(amountMinor, currency)}` : "";
      return {
        title: `${itemName} due today`,
        body: `Your ${statusWord} ${planName} item${amountPart} is expected today.`,
        telegramBody: `📊 <b>${escapeHtml(itemName)} due today</b>\n\nPlan: ${escapeHtml(planName)}${tgAmount}\n\n<a href="https://spencare.vercel.app/cash-flow">View plan</a>`,
      };
    }
    case "PLAN_ITEM_OVERDUE": {
      const { planName, itemName, daysPast } = c as { planName: string; itemName: string; daysPast: number };
      return {
        title: `${itemName} may be overdue`,
        body: `${itemName} in your ${planName} plan was expected ${daysPast} day${daysPast === 1 ? "" : "s"} ago and hasn't been recorded yet.`,
        telegramBody: `📊 <b>${escapeHtml(itemName)} may be overdue</b>\n\nPlan: ${escapeHtml(planName)}\nExpected ${daysPast} day${daysPast === 1 ? "" : "s"} ago\n\n<a href="https://spencare.vercel.app/cash-flow">View plan</a>`,
      };
    }

    // ---- Plan budget risk ----
    case "PLAN_BUDGET_80": {
      const { planName, actualSpendMinor, budgetMinor } = c as {
        planName: string; actualSpendMinor: number; budgetMinor: number;
      };
      return {
        title: `${planName} budget getting close`,
        body: `You've used ${fmt(actualSpendMinor, currency)} of your ${fmt(budgetMinor, currency)} ${planName} budget.`,
        telegramBody: `📊 <b>${escapeHtml(planName)} budget getting close</b>\n\nSpent: ${fmt(actualSpendMinor, currency)} of ${fmt(budgetMinor, currency)}\n\n<a href="https://spencare.vercel.app/cash-flow">View plan</a>`,
      };
    }
    case "PLAN_BUDGET_OVER": {
      const { planName, overByMinor } = c as { planName: string; overByMinor: number };
      return {
        title: `${planName} budget exceeded`,
        body: `Your ${planName} spending is ${fmt(overByMinor, currency)} over the plan's budget.`,
        telegramBody: `📊 <b>${escapeHtml(planName)} budget exceeded</b>\n\nOver by: ${fmt(overByMinor, currency)}\n\n<a href="https://spencare.vercel.app/cash-flow">View plan</a>`,
      };
    }
    case "PLAN_COMPLETED": {
      const { planName } = c as { planName: string };
      return {
        title: `${planName} complete`,
        body: `You completed your ${planName} plan.`,
        telegramBody: `📊 <b>${escapeHtml(planName)} complete</b>\n\nYou completed this plan.\n\n<a href="https://spencare.vercel.app/cash-flow">View plans</a>`,
      };
    }

    // ---- Transaction alerts ----
    case "TRANSACTION_LARGE": {
      const { amountMinor, merchant } = c as { amountMinor: number; merchant: string | null };
      return {
        title: "Large transaction recorded",
        body: `A ${fmt(amountMinor, currency)} expense${merchant ? ` at ${merchant}` : ""} was added. Check that it looks right.`,
        emailSubject: `Large transaction recorded — ${fmt(amountMinor, currency)}`,
        slackBody: `*Amount:* ${fmt(amountMinor, currency)}${merchant ? `\n*Merchant:* ${merchant}` : ""}`,
        telegramBody: `⚡ <b>Large transaction recorded</b>\n\nAmount: ${fmt(amountMinor, currency)}${merchant ? `\nMerchant: ${escapeHtml(merchant)}` : ""}\n\n<a href="https://spencare.vercel.app/cash-flow">View transactions</a>`,
      };
    }
    case "TRANSACTION_UNUSUAL": {
      const { amountMinor, categoryName } = c as { amountMinor: number; categoryName: string | null };
      return {
        title: "Unusual transaction",
        body: `A ${fmt(amountMinor, currency)} transaction${categoryName ? ` in ${categoryName}` : ""} looks outside your normal patterns.`,
        telegramBody: `⚡ <b>Unusual transaction</b>\n\nAmount: ${fmt(amountMinor, currency)}${categoryName ? `\nCategory: ${escapeHtml(categoryName)}` : ""}\n\n<a href="https://spencare.vercel.app/cash-flow">View transactions</a>`,
      };
    }

    // ---- Security notifications ----
    case "SECURITY_PASSWORD_CHANGED": {
      return {
        title: "Password changed",
        body: "Your Spenmate password was changed. If this wasn't you, contact support immediately.",
        emailSubject: "Your Spenmate password was changed",
        telegramBody: `🔒 <b>Password changed</b>\n\nYour Spenmate password was changed. If this wasn't you, secure your account immediately.\n\n<a href="https://spencare.vercel.app/settings/security">Review security settings</a>`,
      };
    }
    case "SECURITY_NEW_LOGIN": {
      const { location } = c as { location?: string };
      return {
        title: "New sign-in to Spenmate",
        body: `Someone signed in to your account${location ? ` from ${location}` : ""}. If this wasn't you, secure your account now.`,
        emailSubject: "New sign-in to your Spenmate account",
        telegramBody: `🔒 <b>New sign-in to Spenmate</b>\n\n${location ? `Location: ${escapeHtml(location)}\n\n` : ""}If this wasn't you, secure your account now.\n\n<a href="https://spencare.vercel.app/settings/security">Review security settings</a>`,
      };
    }
    case "SECURITY_2FA_CHANGED": {
      return {
        title: "Two-factor authentication changed",
        body: "Your two-factor authentication settings were updated. If this wasn't you, secure your account now.",
        emailSubject: "Your two-factor authentication was changed",
        telegramBody: `🔒 <b>Two-factor authentication changed</b>\n\nYour 2FA settings were updated. If this wasn't you, secure your account now.\n\n<a href="https://spencare.vercel.app/settings/security">Review security settings</a>`,
      };
    }

    // ---- Integration events ----
    case "GMAIL_CONNECTED": {
      return {
        title: "Gmail connected",
        body: "Spenmate will now check your Gmail for financial emails and add them to your review queue.",
        telegramBody: `📧 <b>Gmail connected</b>\n\nSpenmate will now check your Gmail for financial emails and add them to your review queue.\n\n<a href="https://spencare.vercel.app/settings">View Gmail settings</a>`,
      };
    }
    case "GMAIL_CONNECTION_ERROR": {
      return {
        title: "Gmail sync issue",
        body: "There was a problem syncing your Gmail. Go to Settings to reconnect.",
        telegramBody: `📧 <b>Gmail sync issue</b>\n\nThere was a problem syncing your Gmail.\n\n<a href="https://spencare.vercel.app/settings">Reconnect Gmail</a>`,
      };
    }
    case "MCP_CONNECTED": {
      const { clientName } = c as { clientName: string };
      return {
        title: `MCP session connected`,
        body: `${clientName} connected to your Spenmate account. Revoke it in Settings if this wasn't you.`,
        telegramBody: `🔗 <b>MCP session connected</b>\n\n${escapeHtml(clientName)} connected to your Spenmate account. Revoke it in Settings if this wasn't you.\n\n<a href="https://spencare.vercel.app/settings">Review MCP sessions</a>`,
      };
    }
    case "MCP_REVOKED": {
      const { clientName } = c as { clientName: string };
      return {
        title: `MCP session revoked`,
        body: `${clientName} has been disconnected from your Spenmate account.`,
        telegramBody: `🔗 <b>MCP session revoked</b>\n\n${escapeHtml(clientName)} has been disconnected from your Spenmate account.\n\n<a href="https://spencare.vercel.app/settings">View MCP settings</a>`,
      };
    }

    // ---- Summary reports ----
    case "WEEKLY_SUMMARY": {
      const { spentMinor, incomeMinor, topCategoryName, netMinor, transactionCount } = c as {
        spentMinor: number; incomeMinor: number; topCategoryName: string | null;
        netMinor?: number; transactionCount?: number;
      };
      const topCat = topCategoryName ? ` Most spending went to ${topCategoryName}.` : "";
      const tgTopCat = topCategoryName ? `\n• Top category: ${escapeHtml(topCategoryName)}` : "";
      const netPart = typeof netMinor === "number" ? ` Net: ${netMinor >= 0 ? "+" : ""}${fmt(Math.abs(netMinor), currency)}.` : "";
      const tgNet = typeof netMinor === "number" ? `\n• Net: ${netMinor >= 0 ? "+" : ""}${fmt(Math.abs(netMinor), currency)}` : "";
      const tgCount = typeof transactionCount === "number" ? `\n• Transactions: ${transactionCount}` : "";
      const bodyText = spentMinor === 0 && incomeMinor > 0
        ? `This week: ${fmt(incomeMinor, currency)} received. No expenses recorded.${netPart}${topCat}`
        : `This week: ${fmt(spentMinor, currency)} spent, ${fmt(incomeMinor, currency)} received.${netPart}${topCat}`;
      const tgSpentLine = spentMinor === 0 && incomeMinor > 0
        ? `• No expenses recorded`
        : `• Spent: ${fmt(spentMinor, currency)}`;
      return {
        title: "Your weekly summary",
        body: bodyText,
        emailSubject: "Your week in review",
        slackBody: spentMinor === 0 && incomeMinor > 0
          ? `*Received:* ${fmt(incomeMinor, currency)}\n*Expenses:* None recorded${typeof netMinor === "number" ? `\n*Net:* +${fmt(netMinor, currency)}` : ""}${topCategoryName ? `\n*Top category:* ${topCategoryName}` : ""}`
          : `*Spent:* ${fmt(spentMinor, currency)}\n*Received:* ${fmt(incomeMinor, currency)}${typeof netMinor === "number" ? `\n*Net:* ${netMinor >= 0 ? "+" : ""}${fmt(Math.abs(netMinor), currency)}` : ""}${topCategoryName ? `\n*Top category:* ${topCategoryName}` : ""}`,
        telegramBody: `📈 <b>Your weekly summary</b>\n\n${tgSpentLine}\n• Received: ${fmt(incomeMinor, currency)}${tgNet}${tgCount}${tgTopCat}\n\n<a href="https://spencare.vercel.app">Open Spenmate</a>`,
      };
    }
    case "MONTHLY_SUMMARY": {
      const { monthName, spentMinor, incomeMinor, savingsRatePct, netMinor, transactionCount } = c as {
        monthName: string; spentMinor: number; incomeMinor: number; savingsRatePct: number | null;
        netMinor?: number; transactionCount?: number;
      };
      const savingsPart = savingsRatePct !== null ? ` Savings rate: ${savingsRatePct}%.` : "";
      const tgSavings = savingsRatePct !== null ? `\n• Savings rate: ${savingsRatePct}%` : "";
      const tgCount = typeof transactionCount === "number" ? `\n• Transactions: ${transactionCount}` : "";
      const bodyText = spentMinor === 0 && incomeMinor > 0
        ? `${monthName}: ${fmt(incomeMinor, currency)} received. No expenses recorded.${savingsPart}`
        : `${monthName}: ${fmt(spentMinor, currency)} spent, ${fmt(incomeMinor, currency)} received.${savingsPart}`;
      const tgSpentLine = spentMinor === 0 && incomeMinor > 0
        ? `• No expenses recorded`
        : `• Spent: ${fmt(spentMinor, currency)}`;
      return {
        title: `${monthName} summary`,
        body: bodyText,
        emailSubject: `${monthName} financial summary`,
        slackBody: spentMinor === 0 && incomeMinor > 0
          ? `*Month:* ${monthName}\n*Received:* ${fmt(incomeMinor, currency)}\n*Expenses:* None recorded${savingsRatePct !== null ? `\n*Savings rate:* ${savingsRatePct}%` : ""}`
          : `*Month:* ${monthName}\n*Spent:* ${fmt(spentMinor, currency)}\n*Received:* ${fmt(incomeMinor, currency)}${savingsRatePct !== null ? `\n*Savings rate:* ${savingsRatePct}%` : ""}`,
        telegramBody: `📈 <b>${escapeHtml(monthName)} summary</b>\n\n${tgSpentLine}\n• Received: ${fmt(incomeMinor, currency)}${tgSavings}${tgCount}\n\n<a href="https://spencare.vercel.app">Open Spenmate</a>`,
      };
    }

    case "DAILY_SUMMARY": {
      const {
        spentMinor, incomeMinor, netMinor, transactionCount,
        topCategoryName, insight, hasActivity,
      } = c as {
        spentMinor: number;
        incomeMinor: number;
        netMinor: number;
        transactionCount: number;
        topCategoryName: string | null;
        insight: string | null;
        hasActivity: boolean;
      };

      if (!hasActivity) {
        const formattedDate = c.formattedDate as string | undefined;
        const quietBody = "No spending or income was recorded today. Your financial picture is steady.";
        return {
          title: "Your daily summary",
          body: quietBody,
          emailSubject: formattedDate ? `No activity today — ${formattedDate}` : "Your daily summary",
          telegramBody: `No spending or income recorded today.\n\nYour financial picture is steady.\n\n<a href="https://spencare.vercel.app">Open Spenmate</a>`,
        };
      }

      const netSign = netMinor >= 0 ? "+" : "";
      const inAppBody = spentMinor === 0 && incomeMinor > 0
        ? `${fmt(incomeMinor, currency)} received today. No expenses recorded.`
        : [
            spentMinor > 0 ? `Spending: ${fmt(spentMinor, currency)}` : null,
            incomeMinor > 0 ? `Income: ${fmt(incomeMinor, currency)}` : null,
            `Net: ${netSign}${fmt(Math.abs(netMinor), currency)}`,
            transactionCount > 0 ? `${transactionCount} transaction${transactionCount === 1 ? "" : "s"}` : null,
          ].filter(Boolean).join(" · ");

      const lines: string[] = (spentMinor === 0 && incomeMinor > 0
        ? [
            "<b>Today</b>",
            `• Income: ${fmt(incomeMinor, currency)}`,
            `• No expenses recorded`,
            `• Net cash flow: ${netSign}${fmt(Math.abs(netMinor), currency)}`,
            transactionCount > 0 ? `• Transactions: ${transactionCount}` : null,
          ]
        : [
            "<b>Today</b>",
            spentMinor > 0 ? `• Spending: ${fmt(spentMinor, currency)}` : null,
            incomeMinor > 0 ? `• Income: ${fmt(incomeMinor, currency)}` : null,
            `• Net cash flow: ${netSign}${fmt(Math.abs(netMinor), currency)}`,
            `• Transactions: ${transactionCount}`,
          ]
      ).filter((l): l is string => l !== null);

      if (topCategoryName) {
        lines.push("", "<b>Worth knowing</b>", `• ${escapeHtml(topCategoryName)} was your largest spending category today.`);
      }
      if (insight) {
        lines.push("", `<i>${escapeHtml(insight)}</i>`);
      }
      lines.push("", `<a href="https://spencare.vercel.app">Open Spenmate</a>`);

      const formattedDate = c.formattedDate as string | undefined;
      return {
        title: "Your daily summary",
        body: inAppBody,
        emailSubject: formattedDate ? `Your money update — ${formattedDate}` : "Your daily summary",
        telegramBody: lines.join("\n"),
      };
    }

    // ---- Vehicle events ----
    case "VEHICLE_MAINTENANCE_DUE": {
      const { vehicleName, title: serviceTitle, nextDueDate } = c as {
        vehicleName: string; title: string; nextDueDate: string | null;
      };
      const when = nextDueDate ? ` on ${nextDueDate}` : "";
      return {
        title: `${serviceTitle} due`,
        body: `${serviceTitle} is due${when} for ${vehicleName}.`,
        telegramBody: `🔧 <b>Maintenance due for ${escapeHtml(vehicleName)}</b>\n\n${escapeHtml(serviceTitle)} is scheduled${when}.\n\n<a href="https://spencare.vercel.app/vehicles">Open Spenmate</a>`,
      };
    }
    case "VEHICLE_MAINTENANCE_OVERDUE": {
      const { vehicleName, title: serviceTitle } = c as { vehicleName: string; title: string };
      return {
        title: `${serviceTitle} overdue`,
        body: `${serviceTitle} is overdue on ${vehicleName}.`,
        telegramBody: `⚠️ <b>Maintenance overdue for ${escapeHtml(vehicleName)}</b>\n\n${escapeHtml(serviceTitle)} is past due.\n\n<a href="https://spencare.vercel.app/vehicles">Open Spenmate</a>`,
      };
    }
    case "VEHICLE_ODOMETER_DUE": {
      const { vehicleName, title: serviceTitle, kmRemaining } = c as {
        vehicleName: string; title: string; kmRemaining: number;
      };
      return {
        title: `${serviceTitle} due in ${kmRemaining} km`,
        body: `${serviceTitle} is due in ${kmRemaining} km for ${vehicleName}.`,
        telegramBody: `🔧 <b>Service due for ${escapeHtml(vehicleName)}</b>\n\n${escapeHtml(serviceTitle)} is scheduled in ${kmRemaining} km.\n\n<a href="https://spencare.vercel.app/vehicles">Open Spenmate</a>`,
      };
    }
    case "VEHICLE_ODOMETER_OVERDUE": {
      const { vehicleName, title: serviceTitle, kmRemaining } = c as {
        vehicleName: string; title: string; kmRemaining: number;
      };
      const overdue = Math.abs(kmRemaining);
      return {
        title: `${serviceTitle} overdue by ${overdue} km`,
        body: `${serviceTitle} on ${vehicleName} is ${overdue} km overdue.`,
        telegramBody: `⚠️ <b>Service overdue for ${escapeHtml(vehicleName)}</b>\n\n${escapeHtml(serviceTitle)} is ${overdue} km past its service interval.\n\n<a href="https://spencare.vercel.app/vehicles">Open Spenmate</a>`,
      };
    }
    case "VEHICLE_DOCUMENT_EXPIRING_30": {
      const { vehicleName, documentTitle, expiryDate } = c as {
        vehicleName: string; documentTitle: string; expiryDate: string;
      };
      return {
        title: `${documentTitle} expiring in 30 days`,
        body: `${documentTitle} for ${vehicleName} expires on ${expiryDate}.`,
        telegramBody: `📄 <b>${escapeHtml(documentTitle)} expiring soon</b>\n\nVehicle: ${escapeHtml(vehicleName)}\nExpiry: ${expiryDate}\n\n<a href="https://spencare.vercel.app/vehicles">Open Spenmate</a>`,
      };
    }
    case "VEHICLE_DOCUMENT_EXPIRING_7": {
      const { vehicleName, documentTitle, expiryDate } = c as {
        vehicleName: string; documentTitle: string; expiryDate: string;
      };
      return {
        title: `${documentTitle} expiring in 7 days`,
        body: `${documentTitle} for ${vehicleName} expires on ${expiryDate}.`,
        telegramBody: `📄 <b>${escapeHtml(documentTitle)} expiring in 7 days</b>\n\nVehicle: ${escapeHtml(vehicleName)}\nExpiry: ${expiryDate}\n\n<a href="https://spencare.vercel.app/vehicles">Open Spenmate</a>`,
      };
    }
    case "VEHICLE_DOCUMENT_EXPIRING_1": {
      const { vehicleName, documentTitle, expiryDate } = c as {
        vehicleName: string; documentTitle: string; expiryDate: string;
      };
      return {
        title: `${documentTitle} expires tomorrow`,
        body: `${documentTitle} for ${vehicleName} expires tomorrow (${expiryDate}).`,
        telegramBody: `🚨 <b>${escapeHtml(documentTitle)} expires tomorrow</b>\n\nVehicle: ${escapeHtml(vehicleName)}\nExpiry: ${expiryDate}\n\n<a href="https://spencare.vercel.app/vehicles">Open Spenmate</a>`,
      };
    }
    case "VEHICLE_DOCUMENT_EXPIRED": {
      const { vehicleName, documentTitle } = c as { vehicleName: string; documentTitle: string };
      return {
        title: `${documentTitle} expired`,
        body: `${documentTitle} for ${vehicleName} has expired. Renew it now.`,
        telegramBody: `🚨 <b>${escapeHtml(documentTitle)} expired</b>\n\nVehicle: ${escapeHtml(vehicleName)}\nPlease renew immediately.\n\n<a href="https://spencare.vercel.app/vehicles">Open Spenmate</a>`,
      };
    }
    case "VEHICLE_FUEL_LOGGED": {
      const { vehicleName, fuelLitres, totalCostMinor, currency: fuelCurrency } = c as {
        vehicleName: string; fuelLitres: number; totalCostMinor: number | null; currency: string;
      };
      const costPart = totalCostMinor !== null ? ` for ${fmt(totalCostMinor, fuelCurrency)}` : "";
      return {
        title: "Fuel logged",
        body: `${fuelLitres.toFixed(2)} L added to ${vehicleName}${costPart}.`,
        telegramBody: `⛽ <b>Fuel logged for ${escapeHtml(vehicleName)}</b>\n\n${fuelLitres.toFixed(2)} L${costPart}\n\n<a href="https://spencare.vercel.app/vehicles">Open Spenmate</a>`,
      };
    }

    default: {
      return {
        title: "Spenmate update",
        body: "Something worth knowing happened in your account.",
      };
    }
  }
}
