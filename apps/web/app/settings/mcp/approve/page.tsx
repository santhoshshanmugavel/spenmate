import Link from "next/link";
import { proposeTransferSchema } from "@spencare/validation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { approveMcpTransferAction } from "./actions";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * The displayed values come from the stored proposal and owned accounts, not
 * the assistant's preview. The approval RPC compares this exact payload again.
 */
export default async function ApproveMcpTransferPage({
  searchParams,
}: {
  searchParams: Promise<{ confirmation?: string; session?: string }>;
}) {
  const { confirmation, session } = await searchParams;
  const supabase = await createServerSupabaseClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user || !confirmation || !session || !UUID.test(confirmation) || !UUID.test(session)) {
    return <p>Sign in and open a valid transfer approval link.</p>;
  }

  const [proposalResult, sessionResult, profileResult] = await Promise.all([
    supabase.from("pending_confirmations").select("id,source,command_type,payload,status,expires_at")
      .eq("id", confirmation).eq("user_id", user.id).maybeSingle(),
    supabase.from("mcp_sessions").select("id,client_name,scopes,expires_at,revoked_at")
      .eq("id", session).eq("user_id", user.id).maybeSingle(),
    supabase.from("profiles").select("privacy_mode_enabled").eq("user_id", user.id).maybeSingle(),
  ]);
  const proposal = proposalResult.data;
  const mcpSession = sessionResult.data;
  const parsed = proposeTransferSchema.safeParse(proposal?.payload);
  if (
    proposalResult.error || sessionResult.error || profileResult.error || !profileResult.data
    || !proposal || proposal.source !== "mcp" || proposal.command_type !== "transfer"
    || proposal.status !== "pending" || new Date(proposal.expires_at).getTime() <= Date.now()
    || !mcpSession || mcpSession.revoked_at || !mcpSession.scopes.includes("write")
    || (mcpSession.expires_at && new Date(mcpSession.expires_at).getTime() <= Date.now())
    || !parsed.success
  ) {
    return <p>This transfer or MCP session is unavailable. Ask your assistant for a new proposal.</p>;
  }
  if (profileResult.data.privacy_mode_enabled) {
    return <p>Turn off Privacy Mode in Spenmate before reviewing a transfer approval.</p>;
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

  const amount = new Intl.NumberFormat("en-IN", { style: "currency", currency: from.currency })
    .format(parsed.data.amountMinor / 100);
  const approve = approveMcpTransferAction.bind(null, proposal.id, mcpSession.id, proposal.payload);
  return (
    <main className="mx-auto max-w-xl space-y-4 p-4">
      <Link href="/settings/mcp" className="text-sm text-muted-foreground">Back to MCP settings</Link>
      <Card>
        <CardHeader><CardTitle>Review MCP transfer</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <p>Approve this exact transfer for <strong>{mcpSession.client_name}</strong>. Approving records it in Spenmate; nothing further happens in your assistant.</p>
          <dl className="space-y-2 text-sm">
            <div><dt className="font-medium">From</dt><dd>{from.name}</dd></div>
            <div><dt className="font-medium">To</dt><dd>{to.name}</dd></div>
            <div><dt className="font-medium">Amount</dt><dd>{amount}</dd></div>
            <div><dt className="font-medium">Date and time</dt><dd>{parsed.data.occurredAt}</dd></div>
            {parsed.data.description && <div><dt className="font-medium">Description</dt><dd>{parsed.data.description}</dd></div>}
          </dl>
          <p className="text-sm text-muted-foreground">Approval expires in five minutes or when the proposal expires, whichever comes first.</p>
          <form action={approve}><Button type="submit">Approve this transfer</Button></form>
        </CardContent>
      </Card>
    </main>
  );
}
