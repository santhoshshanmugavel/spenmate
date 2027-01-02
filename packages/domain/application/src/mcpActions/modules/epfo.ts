import { z } from "zod";
import {
  addEpfoEmploymentSchema,
  correctEpfoBalanceSchema,
  createEpfoAccountSchema,
  endEpfoEmploymentSchema,
  recordEpfoContributionSchema,
  upsertEpfoContributionProfileSchema,
} from "@spencare/validation";
import {
  addEpfoEmployment,
  correctEpfoBalance,
  createEpfoAccount,
  endEpfoEmployment,
  recordEpfoContribution,
  upsertEpfoContributionProfile,
} from "../../commands/epfo.js";
import { getEpfoAccountOverview } from "../../queries/epfo.js";
import { getAccount, listAccounts } from "../../queries/accounts.js";
import type { AuthContext } from "../../types.js";
import {
  McpActionError,
  assertUnchanged,
  defineMcpAction,
  isoDate,
  isoDateOrDateTime,
  minorUnits,
  notFound,
  unwrap,
  uuid,
  type AnyMcpAction,
} from "../types.js";

/*
 * EPFO writes. Every mutation goes through the canonical command (which calls a
 * SECURITY DEFINER RPC) with the approving user's own session. EPFO ledger
 * entries are not transactions: they never create income, expense or transfers.
 *
 * Passbook import is deliberately absent: it needs the PDF bytes, and a batch
 * can't be reviewed from a chat client.
 */

function isRealDate(value: string): boolean {
  const day = value.slice(0, 10);
  const date = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === day && !Number.isNaN(Date.parse(value));
}

const day = isoDate.refine(isRealDate, "That date doesn't exist.");
const moment = isoDateOrDateTime.refine(isRealDate, "That date doesn't exist.");

const KIND_LABEL = { employee_epf: "Employee EPF", employer_epf: "Employer EPF", eps: "EPS (pension)" } as const;
const KIND_ENTRY_TYPE = {
  employee_epf: "employee_contribution",
  employer_epf: "employer_epf_contribution",
  eps: "eps_contribution",
} as const;

const APPROVAL = " Nothing changes until the user approves it in Spenmate.";
const IDS = " Get ids from getEpfoOverview.";
const LEDGER = " This updates the EPFO ledger only; it creates no transaction and moves no bank money.";

const sameId = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function fields(...entries: [string, string | null | undefined][]): { label: string; value: string }[] {
  return entries.filter((entry): entry is [string, string] => Boolean(entry[1])).map(([label, value]) => ({ label, value }));
}

/** Runs a canonical schema for its cross-field rules. */
function canonical(schema: z.ZodType, input: unknown): void {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new McpActionError("validation_error", issue ? `${issue.path.join(".") || "input"}: ${issue.message}` : "That input is invalid.");
  }
}

async function requireEpfoAccount(ctx: AuthContext, accountId: string) {
  const account = await getAccount(ctx, accountId);
  if (!account) throw notFound("EPFO account");
  if (account.type !== "epfo" || account.is_archived) {
    throw new McpActionError("account_not_eligible", "That account is not an active EPFO account.");
  }
  return account;
}

async function requireAccountOverview(ctx: AuthContext, accountId: string) {
  const account = await requireEpfoAccount(ctx, accountId);
  return { account, overview: await getEpfoAccountOverview(ctx, account.id) };
}

function requireEmployment<T extends { id: string }>(employments: T[], employmentId: string): T {
  const employment = employments.find((candidate) => sameId(candidate.id, employmentId));
  if (!employment) throw notFound("employment");
  return employment;
}

/** The end-employment command takes no account id, so look across the user's EPFO accounts. */
async function findEmployment(ctx: AuthContext, employmentId: string) {
  const accounts = (await listAccounts(ctx, { includeArchived: true })).filter((account) => account.type === "epfo");
  for (const account of accounts) {
    const overview = await getEpfoAccountOverview(ctx, account.id);
    const employment = overview.employments.find((candidate) => sameId(candidate.id, employmentId));
    if (employment) return { account, employment };
  }
  throw notFound("employment");
}

const proposeCreateEpfoAccount = defineMcpAction({
  name: "proposeCreateEpfoAccount",
  description:
    "Propose adding an EPFO (provident fund) account with its current balance as the opening balance, in minor units (0 if none). asOf is the date of that balance. Ask the user for the figure; never estimate it." +
    APPROVAL,
  shape: {
    name: createEpfoAccountSchema.shape.name,
    currency: createEpfoAccountSchema.shape.currency,
    openingBalanceMinor: createEpfoAccountSchema.shape.openingBalanceMinor,
    asOf: moment,
  },
  preview: async (_ctx, input, { money }) => ({
    summary: `Add EPFO account "${input.name}"`,
    fields: fields(
      ["Name", input.name],
      ["Opening balance", money(input.openingBalanceMinor, input.currency)],
      ["As of", input.asOf],
    ),
  }),
  execute: async (ctx, input) => ({ accountId: unwrap(await createEpfoAccount.execute(ctx, input)).id }),
});

const proposeAddEpfoEmployment = defineMcpAction({
  name: "proposeAddEpfoEmployment",
  description: "Propose adding an employment to an EPFO account. Omit endDate for the current job." + IDS + APPROVAL,
  shape: {
    accountId: addEpfoEmploymentSchema.shape.accountId,
    employerName: addEpfoEmploymentSchema.shape.employerName,
    startDate: day,
    endDate: day.nullable().optional(),
    memberId: addEpfoEmploymentSchema.shape.memberId,
    notes: addEpfoEmploymentSchema.shape.notes,
  },
  check: (input) => canonical(addEpfoEmploymentSchema, input),
  preview: async (ctx, input) => {
    const { account, overview } = await requireAccountOverview(ctx, input.accountId);
    if (input.memberId && overview.employments.some((employment) => employment.member_id === input.memberId)) {
      throw new McpActionError("duplicate_member_id", "This account already has an employment with that member ID.");
    }
    return {
      summary: `Add employment at "${input.employerName}" to "${account.name}"`,
      fields: fields(
        ["EPFO account", account.name],
        ["Employer", input.employerName],
        ["Start date", input.startDate],
        ["End date", input.endDate ?? "Current job"],
        ["Member ID", input.memberId],
        ["Notes", input.notes],
      ),
    };
  },
  execute: async (ctx, input) => ({ employmentId: unwrap(await addEpfoEmployment.execute(ctx, input)).id }),
});

const proposeEndEpfoEmployment = defineMcpAction({
  name: "proposeEndEpfoEmployment",
  description: "Propose marking an EPFO employment as ended. History and ledger entries are kept." + IDS + APPROVAL,
  shape: {
    employmentId: endEpfoEmploymentSchema.shape.employmentId,
    endDate: day,
  },
  preview: async (ctx, input) => {
    const { account, employment } = await findEmployment(ctx, input.employmentId);
    if (input.endDate < employment.start_date) {
      throw new McpActionError("end_before_start", "End date must be on or after the start date.");
    }
    return {
      summary: `End employment at "${employment.employer_name}"`,
      fields: fields(
        ["EPFO account", account.name],
        ["Employer", employment.employer_name],
        ["Start date", employment.start_date],
        ["Current end date", employment.end_date ?? "Current job"],
        ["New end date", input.endDate],
      ),
    };
  },
  execute: async (ctx, input) => ({ employmentId: unwrap(await endEpfoEmployment.execute(ctx, input)).id }),
});

const PROFILE_MODE_FIELDS = {
  fixed: ["amountMinor"],
  percent: ["percentNum", "percentDen", "baseAmountMinor"],
  imported: [],
  none: [],
} as const;

const proposeUpsertEpfoContributionProfile = defineMcpAction({
  name: "proposeUpsertEpfoContributionProfile",
  description:
    "Propose setting the expected monthly contribution for one employment and kind; it replaces the active one. mode fixed needs amountMinor; percent needs percentNum, percentDen and baseAmountMinor (12% is 12/100); imported and none take no figures. This is a plan only and changes no balance." +
    IDS + APPROVAL,
  shape: {
    accountId: uuid,
    // Required here: account-wide profiles are ignored by projections and are never replaced.
    employmentId: uuid,
    kind: recordEpfoContributionSchema.shape.kind,
    mode: z.enum(["fixed", "percent", "imported", "none"]),
    effectiveFrom: day,
    amountMinor: minorUnits.optional(),
    percentNum: z.number().int().positive().optional(),
    percentDen: z.number().int().positive().optional(),
    baseAmountMinor: minorUnits.optional(),
  },
  check: (input) => {
    canonical(upsertEpfoContributionProfileSchema, input);
    const allowed: readonly string[] = PROFILE_MODE_FIELDS[input.mode];
    const extra = (["amountMinor", "percentNum", "percentDen", "baseAmountMinor"] as const).find(
      (key) => input[key] !== undefined && !allowed.includes(key),
    );
    if (extra) throw new McpActionError("validation_error", `${extra}: not used when mode is ${input.mode}.`);
  },
  preview: async (ctx, input, { money }) => {
    const { account, overview } = await requireAccountOverview(ctx, input.accountId);
    const employment = requireEmployment(overview.employments, input.employmentId);
    const active = overview.contributionProfiles.find(
      (profile) => profile.is_active && profile.employment_id === employment.id && profile.kind === input.kind,
    );
    if (active && !active.effective_to && input.effectiveFrom < active.effective_from) {
      throw new McpActionError("validation_error", `effectiveFrom: must be on or after ${active.effective_from}, when the current profile started.`);
    }
    return {
      summary: `Set the expected ${KIND_LABEL[input.kind]} contribution at "${employment.employer_name}"`,
      fields: fields(
        ["EPFO account", account.name],
        ["Employer", employment.employer_name],
        ["Contribution", KIND_LABEL[input.kind]],
        ["Mode", input.mode],
        ["Monthly amount", input.amountMinor === undefined ? undefined : money(input.amountMinor, account.currency)],
        ["Percentage", input.percentNum === undefined ? undefined : `${input.percentNum}/${input.percentDen}`],
        ["Of base", input.baseAmountMinor === undefined ? undefined : money(input.baseAmountMinor, account.currency)],
        ["Effective from", input.effectiveFrom],
        ["Replaces", active ? `The ${active.mode} profile from ${active.effective_from}` : undefined],
      ),
    };
  },
  execute: async (ctx, input) => {
    const row = unwrap(await upsertEpfoContributionProfile.execute(ctx, upsertEpfoContributionProfileSchema.parse(input)));
    return { profileId: row.id };
  },
});

const proposeRecordEpfoContribution = defineMcpAction({
  name: "proposeRecordEpfoContribution",
  description:
    "Propose recording an actual EPFO contribution in minor units. Give employmentId so it reconciles with the expected amount. The entry can't be edited or deleted, only offset with proposeCorrectEpfoBalance." +
    LEDGER + IDS + APPROVAL,
  shape: {
    accountId: recordEpfoContributionSchema.shape.accountId,
    employmentId: recordEpfoContributionSchema.shape.employmentId,
    kind: recordEpfoContributionSchema.shape.kind,
    amountMinor: recordEpfoContributionSchema.shape.amountMinor,
    occurredAt: moment,
    description: recordEpfoContributionSchema.shape.description,
    externalReference: recordEpfoContributionSchema.shape.externalReference,
  },
  preview: async (ctx, input, { money }) => {
    const { account, overview } = await requireAccountOverview(ctx, input.accountId);
    const employment = input.employmentId ? requireEmployment(overview.employments, input.employmentId) : null;
    if (input.externalReference && overview.entries.some((entry) => entry.externalReference === input.externalReference)) {
      throw new McpActionError("duplicate_reference", "An EPFO entry with that reference is already recorded.");
    }
    const month = input.occurredAt.slice(0, 7);
    const alreadyRecorded = overview.entries.some(
      (entry) =>
        entry.entryType === KIND_ENTRY_TYPE[input.kind] &&
        entry.occurredAt.slice(0, 7) === month &&
        entry.employmentId === (employment?.id ?? null),
    );
    return {
      summary: `Record an actual ${KIND_LABEL[input.kind]} contribution in "${account.name}"`,
      fields: fields(
        ["EPFO account", account.name],
        ["Employer", employment?.employer_name ?? "Not linked"],
        ["Contribution", KIND_LABEL[input.kind]],
        ["Amount", money(input.amountMinor, account.currency)],
        ["Date", input.occurredAt],
        ["Description", input.description],
        ["Reference", input.externalReference],
        ["Check", alreadyRecorded ? `A ${KIND_LABEL[input.kind]} contribution for ${month} is already recorded` : undefined],
      ),
    };
  },
  execute: async (ctx, input) => ({ entryId: unwrap(await recordEpfoContribution.execute(ctx, input)).id }),
});

const proposeCorrectEpfoBalance = defineMcpAction({
  name: "proposeCorrectEpfoBalance",
  description:
    "Propose correcting an EPFO balance with a signed adjustment in minor units (deltaMinor = correct balance minus the current balance from getEpfoOverview). A reason is required; earlier entries are not changed." +
    LEDGER + IDS + APPROVAL,
  shape: {
    accountId: correctEpfoBalanceSchema.shape.accountId,
    deltaMinor: correctEpfoBalanceSchema.shape.deltaMinor,
    reason: correctEpfoBalanceSchema.shape.reason,
    occurredAt: moment,
  },
  pinned: { reviewedBalanceMinor: z.number().int() },
  pin: async (ctx, input) => ({
    reviewedBalanceMinor: Number((await requireAccountOverview(ctx, input.accountId)).overview.balance.totalMinor),
  }),
  preview: async (ctx, input, { money }) => {
    const { account, overview } = await requireAccountOverview(ctx, input.accountId);
    const current = overview.balance.totalMinor;
    assertUnchanged(input.reviewedBalanceMinor, Number(current), "The EPFO balance");
    return {
      summary: `Correct the balance of "${account.name}"`,
      fields: fields(
        ["EPFO account", account.name],
        ["Current balance", money(Number(current), account.currency)],
        ["Adjustment", money(input.deltaMinor, account.currency)],
        ["New balance", money(Number(current + BigInt(input.deltaMinor)), account.currency)],
        ["Reason", input.reason],
        ["Date", input.occurredAt],
      ),
    };
  },
  execute: async (ctx, input) => {
    const { overview } = await requireAccountOverview(ctx, input.accountId);
    assertUnchanged(input.reviewedBalanceMinor, Number(overview.balance.totalMinor), "The EPFO balance");
    const { reviewedBalanceMinor: _reviewed, ...correction } = input;
    return { entryId: unwrap(await correctEpfoBalance.execute(ctx, correction)).id };
  },
});

export const epfoActions: AnyMcpAction[] = [
  proposeCreateEpfoAccount,
  proposeAddEpfoEmployment,
  proposeEndEpfoEmployment,
  proposeUpsertEpfoContributionProfile,
  proposeRecordEpfoContribution,
  proposeCorrectEpfoBalance,
];
