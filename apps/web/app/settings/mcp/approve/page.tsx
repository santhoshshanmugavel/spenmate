import Link from "next/link";
import { proposeTransferSchema } from "@spencare/validation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatMinorUnits } from "@/lib/currency-format";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import {
  approveMcpTransferAction,
  cancelMcpProposalAction,
  confirmMcpProposalAction,
} from "./actions";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const COMMAND_LABELS: Record<string, string> = {
  transfer: "Transfer",
  createTransaction: "Record a transaction",
  updateTransaction: "Update a transaction",
  deleteTransaction: "Delete a transaction",
  createItemizedTransaction: "Record an itemized transaction",
  markBillPaid: "Mark a bill as paid",
  createGoal: "Create a goal",
  updateGoal: "Update a goal",
  contributeToGoal: "Contribute to a goal",
  withdrawFromGoal: "Withdraw from a goal",
  createCommitment: "Create a commitment",
  updateCommitment: "Update a commitment",
  createBudget: "Create a budget",
  createAccount: "Create an account",
  createPlan: "Create a plan",
  updatePlan: "Update a plan",
  createPlanItem: "Add a plan item",
};

const PAYLOAD_LABELS: Record<string, string> = {
  amountMinor: "Amount",
  fromAccountId: "From account",
  toAccountId: "To account",
  accountId: "Account",
  categoryId: "Category",
  occurredAt: "Date and time",
  description: "Description",
  name: "Name",
  targetAmountMinor: "Target amount",
  currency: "Currency",
};

function readPreview(preview: unknown): { summary: string | null; fields: { label: string; value: string }[] } {
  const record = preview && typeof preview === "object" ? (preview as Record<string, unknown>) : {};
  const summary = typeof record.summary === "string" ? record.summary : null;
  const fields = Array.isArray(record.fields)
    ? record.fields.flatMap((field) => {
        if (!field || typeof field !== "object") return [];
        const { label, value } = field as Record<string, unknown>;
        return typeof label === "string" && typeof value === "string" ? [{ label, value }] : [];
      })
    : [];
  return { summary, fields };
}

function formatPayloadValue(key: string, value: unknown, currency: string): string {
  if (value === null || value === undefined) return "Not set";
  if (typeof value === "number" && key.toLowerCase().endsWith("minor")) {
    const money = formatMinorUnits(BigInt(Math.trunc(value)), currency);
    const decimals = money.decimalPart ? `.${money.decimalPart}` : "";
    return `${money.isNegative ? "-" : ""}${money.symbol}${money.integerPart}${decimals}`;
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  const json = JSON.stringify(value);
  return json.length > 300 ? `${json.slice(0, 300)}…` : json;
}

/**
 * Authenticated approval surface for every MCP proposal. MCP itself can no
 * longer confirm anything, so this page (and its server actions) is the only
 * place a user approves an MCP-proposed action. Everything displayed is read
 * from the stored proposal and owned records -- never from assistant text --
 * and the approval actions are bound to that exact stored payload.
 */
export default async function ApproveMcpProposalPage({
  searchParams,
}: {
  searchParams: Promise<{ confirmation?: string; session?: string }>;
}) {
  const { confirmation, session } = await searchParams;
  const supabase = await createServerSupabaseClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user || !confirmation || !session || !UUID.test(confirmation) || !UUID.test(session)) {
    return <p>Sign in and open a valid MCP approval link.</p>;
  }

  const [proposalResult, sessionResult, profileResult] = await Promise.all([
    supabase.from("pending_confirmations").select("id,source,command_type,payload,preview,status,expires_at")
      .eq("id", confirmation).eq("user_id", user.id).maybeSingle(),
    supabase.from("mcp_sessions").select("id,client_name,scopes,expires_at,revoked_at")
      .eq("id", session).eq("user_id", user.id).maybeSingle(),
    supabase.from("profiles").select("privacy_mode_enabled").eq("user_id", user.id).maybeSingle(),
  ]);
  const proposal = proposalResult.data;
  const mcpSession = sessionResult.data;
  if (
    proposalResult.error || sessionResult.error || profileResult.error || !profileResult.data
    || !proposal || proposal.source !== "mcp"
    || proposal.status !== "pending" || new Date(proposal.expires_at).getTime() <= Date.now()
    || !mcpSession || mcpSession.revoked_at || !mcpSession.scopes.includes("write")
    || (mcpSession.expires_at && new Date(mcpSession.expires_at).getTime() <= Date.now())
  ) {
    return <p>This proposal or MCP session is unavailable. Ask your assistant for a new proposal.</p>;
  }
  if (profileResult.data.privacy_mode_enabled) {
    return <p>Turn off Privacy Mode in Spencare before reviewing an MCP approval.</p>;
  }

  const isTransfer = proposal.command_type === "transfer";
  const payload = (proposal.payload ?? {}) as Record<string, unknown>;
  let transfer: { fromName: string; toName: string; currency: string } | null = null;

  if (isTransfer) {
    const parsed = proposeTransferSchema.safeParse(payload);
    if (!parsed.success) {
      return <p>This transfer proposal is invalid. Ask your assistant for a new proposal.</p>;
    }
    const { data: accounts, error: accountsError } = await supabase.from("accounts")
      .select("id,name,type,currency,is_archived,deleted_at")
      .eq("user_id", user.id)
      .in("id", [parsed.data.fromAccountId, parsed.data.toAccountId]);
    const from = accounts?.find((account) => account.id === parsed.data.fromAccountId);
    const to = accounts?.find((account) => account.id === parsed.data.toAccountId);
    if (
      accountsError || !from || !to || from.id === to.id || from.is_archived || to.is_archived
      || from.deleted_at || to.deleted_at || !["bank", "cash"].includes(from.type)
      || !["bank", "cash", "credit_card"].includes(to.type) || from.currency !== to.currency
    ) {
      return <p>The transfer accounts are unavailable. Ask your assistant for a new proposal.</p>;
    }
    transfer = { fromName: from.name, toName: to.name, currency: from.currency };
  }

  const preview = readPreview(proposal.preview);
  let payloadAccountCurrency: string | null = null;
  if (!isTransfer && typeof payload.accountId === "string" && UUID.test(payload.accountId)) {
    const { data: account } = await supabase.from("accounts")
      .select("id,currency")
      .eq("user_id", user.id)
      .eq("id", payload.accountId)
      .maybeSingle();
    payloadAccountCurrency = account?.currency ?? null;
  }
  const currency = transfer?.currency
    ?? payloadAccountCurrency
    ?? (typeof payload.currency === "string" ? payload.currency : "INR");
  const commandLabel = COMMAND_LABELS[proposal.command_type] ?? proposal.command_type;
  const approveTransfer = approveMcpTransferAction.bind(
    null,
    proposal.id,
    mcpSession.id,
    payload as Parameters<typeof approveMcpTransferAction>[2],
  );
  const confirmProposal = confirmMcpProposalAction.bind(null, proposal.id, payload);
  const cancelProposal = cancelMcpProposalAction.bind(null, proposal.id);

  return (
    <main className="mx-auto max-w-xl space-y-4 p-4">
      <Link href="/settings/mcp" className="text-sm text-muted-foreground">Back to MCP settings</Link>
      <Card>
        <CardHeader><CardTitle>Review MCP proposal</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <p>
            <strong>{commandLabel}</strong> proposed by <strong>{mcpSession.client_name}</strong>.
            Nothing changes until you approve it here.
          </p>

          {(preview.summary || preview.fields.length > 0) && (
            <section className="space-y-2">
              <h2 className="text-sm font-semibold">Assistant&apos;s stored summary</h2>
              {preview.summary && <p className="text-sm">{preview.summary}</p>}
              {preview.fields.length > 0 && (
                <dl className="space-y-1 text-sm">
                  {preview.fields.map((field, index) => (
                    <div key={`${field.label}-${index}`}>
                      <dt className="font-medium">{field.label}</dt>
                      <dd>{field.value}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </section>
          )}

          <section className="space-y-2">
            <h2 className="text-sm font-semibold">The exact action you are approving</h2>
            <dl className="space-y-1 text-sm">
              {isTransfer && transfer ? (
                <>
                  <div><dt className="font-medium">From</dt><dd>{transfer.fromName}</dd></div>
                  <div><dt className="font-medium">To</dt><dd>{transfer.toName}</dd></div>
                  <div><dt className="font-medium">Amount</dt><dd>{formatPayloadValue("amountMinor", payload.amountMinor, currency)}</dd></div>
                  <div><dt className="font-medium">Date and time</dt><dd>{String(payload.occurredAt ?? "Not set")}</dd></div>
                  {typeof payload.description === "string" && payload.description && (
                    <div><dt className="font-medium">Description</dt><dd>{payload.description}</dd></div>
                  )}
                </>
              ) : (
                Object.entries(payload).map(([key, value]) => (
                  <div key={key}>
                    <dt className="font-medium">{PAYLOAD_LABELS[key] ?? key}</dt>
                    <dd className="break-words">{formatPayloadValue(key, value, currency)}</dd>
                  </div>
                ))
              )}
            </dl>
          </section>

          <p className="text-sm text-muted-foreground">
            {isTransfer
              ? "Approval expires in five minutes or when the proposal expires, whichever comes first."
              : `This proposal expires at ${proposal.expires_at.slice(0, 16).replace("T", " ")} UTC.`}
          </p>

          <div className="flex flex-wrap gap-2">
            {isTransfer ? (
              <form action={approveTransfer}>
                <Button type="submit">Approve this transfer</Button>
              </form>
            ) : (
              <form action={confirmProposal}>
                <Button type="submit">Approve this action</Button>
              </form>
            )}
            <form action={cancelProposal}>
              <Button type="submit" variant="outline">Cancel proposal</Button>
            </form>
          </div>
        </CardContent>
      </Card>
    </main>
  );
}
