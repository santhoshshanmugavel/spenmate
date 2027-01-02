import Link from "next/link";
import { proposeTransferSchema } from "@spencare/validation";
import { describeProposalPayload, isMcpActionCommandType, renderMcpActionPreview, type PayloadDetail } from "@spencare/domain-application";
import type { ActionPreview } from "@/components/spencare/consequential-action-preview";
import { ConsequentialActionPreview } from "@/components/spencare/consequential-action-preview";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { approveMcpTransferAction } from "./actions";
import { McpProposalApprovalCard } from "./mcp-proposal-approval-card";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const MCP_SETTINGS_ONLY_COMMAND_TYPES = new Set(["updatePrivacyMode", "updateProfile"]);

interface ProposalRow {
  id: string;
  source: string;
  command_type: string;
  payload: unknown;
  preview: unknown;
  status: string;
  expires_at: string;
  mcp_session_id: string | null;
}

interface SessionRow {
  id: string;
  client_name: string | null;
  scopes: string[];
  expires_at: string | null;
  revoked_at: string | null;
}

function storedPreview(proposal: ProposalRow): ActionPreview {
  // The stored preview is the canonical, server-authored content for this
  // proposal (confirmation-ui-specification.md §6). Values are normalized to
  // strings defensively; nothing from the URL ever reaches the DOM here.
  const raw = (proposal.preview ?? {}) as { summary?: unknown; fields?: unknown };
  const fields = Array.isArray(raw.fields)
    ? raw.fields
        .filter((f): f is { label?: unknown; value?: unknown } => !!f && typeof f === "object")
        .map((f) => ({ label: String(f.label ?? ""), value: String(f.value ?? "") }))
    : [];
  return {
    commandType: proposal.command_type,
    summary: typeof raw.summary === "string" ? raw.summary : "Review this proposed action",
    fields,
    undoable: false,
  };
}

function Unavailable({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-xl space-y-4 p-4">
      <Link href="/settings/mcp" className="text-sm text-muted-foreground">Back to MCP settings</Link>
      <Card><CardContent className="p-6 text-sm text-muted-foreground">{children}</CardContent></Card>
    </main>
  );
}

export default async function ApproveMcpProposalPage({
  searchParams,
}: {
  searchParams: Promise<{ confirmation?: string; session?: string }>;
}) {
  const { confirmation, session } = await searchParams;
  const supabase = await createServerSupabaseClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user || !confirmation || !UUID.test(confirmation) || (session && !UUID.test(session))) {
    return <Unavailable>Sign in and open a valid approval link.</Unavailable>;
  }

  const [proposalResult, profileResult] = await Promise.all([
    supabase.from("pending_confirmations")
      .select("id,source,command_type,payload,preview,status,expires_at,mcp_session_id")
      .eq("id", confirmation).eq("user_id", user.id).maybeSingle(),
    supabase.from("profiles").select("privacy_mode_enabled").eq("user_id", user.id).maybeSingle(),
  ]);
  const proposal = proposalResult.data as ProposalRow | null;
  // Who asked comes from the proposal, never from the link. A link naming a
  // different session is refused. Older proposals have no stored session.
  if (proposal?.mcp_session_id && session && session !== proposal.mcp_session_id) {
    return <Unavailable>This proposal is unavailable. Ask your assistant for a new one.</Unavailable>;
  }
  const sessionId = proposal?.mcp_session_id ?? session;
  const sessionResult = sessionId
    ? await supabase.from("mcp_sessions")
        .select("id,client_name,scopes,expires_at,revoked_at")
        .eq("id", sessionId).eq("user_id", user.id).maybeSingle()
    : { data: null as null | SessionRow, error: null };
  const mcpSession = sessionResult.data as SessionRow | null;
  if (proposalResult.error || sessionResult.error || profileResult.error || !proposal) {
    return <Unavailable>This proposal is unavailable. Ask your assistant for a new one.</Unavailable>;
  }
  if (proposal.source !== "mcp") {
    // Spensa/web proposals confirm inside their own conversation (the Spensa
    // chat). This page exists for MCP-created proposals only.
    return <Unavailable>This proposal was not created by an MCP client. Open it in the conversation where you approved it.</Unavailable>;
  }

  // Privacy Mode blocks MCP review wholesale (same rule as the transfer
  // page) -- stored previews can contain real amounts, and a masked-by-choice
  // user must not see them anywhere, including their own approval link.
  if (profileResult.data?.privacy_mode_enabled) {
    return <Unavailable>Turn off Privacy Mode in Spenmate before reviewing an approval.</Unavailable>;
  }

  const expired = new Date(proposal.expires_at).getTime() <= Date.now();
  const stale = proposal.status !== "pending" || expired;
  const effectiveStatus = proposal.status === "confirmed" ? "confirmed"
    : proposal.status === "cancelled" ? "cancelled"
    : expired ? "expired"
    : proposal.status;
  const staleState = stale && effectiveStatus === "confirmed" ? ("confirmed" as const)
    : stale && effectiveStatus === "cancelled" ? ("cancelled" as const)
    : stale ? ("expired" as const) : ("proposed" as const);
  let preview = storedPreview(proposal);
  // Registry actions are re-rendered from the stored payload, so the user sees
  // exactly what will run, with current names.
  if (!stale && isMcpActionCommandType(proposal.command_type)) {
    try {
      const fresh = await renderMcpActionPreview(
        { userId: user.id, email: user.email ?? "", supabase, serviceRoleSupabase: supabase },
        proposal.command_type,
        proposal.payload,
      );
      preview = { commandType: proposal.command_type, summary: fresh.summary, fields: fresh.fields, undoable: false };
    } catch {
      return <Unavailable>This proposal refers to something that has changed or no longer exists. Ask your assistant for a new one.</Unavailable>;
    }
  }

  // The previews above are summaries. List every value that will be saved, and
  // refuse to offer approval if that list can't be built.
  let details: PayloadDetail[] = [];
  if (!stale && proposal.command_type !== "transfer") {
    try {
      details = await describeProposalPayload(
        { userId: user.id, email: user.email ?? "", supabase, serviceRoleSupabase: supabase },
        proposal.command_type,
        proposal.payload,
      );
    } catch {
      return <Unavailable>This proposal couldn't be shown in full. Ask your assistant for a new one.</Unavailable>;
    }
  }

  // MCP-created privacy/profile proposals can never be confirmed here (or
  // anywhere) -- they are user-settings-only. `confirmCommand` rejects them
  // too; this page surfaces the policy instead of attempting it.
  if (MCP_SETTINGS_ONLY_COMMAND_TYPES.has(proposal.command_type)) {
    return (
      <main className="mx-auto max-w-xl space-y-4 p-4">
        <Link href="/settings/mcp" className="text-sm text-muted-foreground">Back to MCP settings</Link>
        <Card>
          <CardHeader><CardTitle>Change this in Settings</CardTitle></CardHeader>
          <CardContent className="space-y-3 text-sm">
            <p>
              {proposal.command_type === "updatePrivacyMode"
                ? "This proposal would change Privacy Mode, which only you can change directly."
                : "This proposal would change your profile, which only you can change directly."}
            </p>
            <Button asChild variant="outline" size="touch">
              <Link href={proposal.command_type === "updatePrivacyMode" ? "/settings/privacy" : "/settings/profile"}>
                Open {proposal.command_type === "updatePrivacyMode" ? "Privacy" : "Profile"} settings
              </Link>
            </Button>
          </CardContent>
        </Card>
      </main>
    );
  }

  // ── Transfer: dedicated flow, unchanged (session required) ────────────────
  if (proposal.command_type === "transfer") {
    if (!mcpSession) {
      return <Unavailable>Open the transfer approval link your assistant provided (it includes the session).</Unavailable>;
    }
    const parsed = proposeTransferSchema.safeParse(proposal.payload);
    if (
      stale || !mcpSession || mcpSession.revoked_at || !mcpSession.scopes.includes("write")
      || (mcpSession.expires_at && new Date(mcpSession.expires_at).getTime() <= Date.now())
      || !parsed.success
    ) {
      return <Unavailable>This transfer or MCP session is unavailable. Ask your assistant for a new proposal.</Unavailable>;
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
      return <Unavailable>The transfer accounts are unavailable. Ask your assistant for a new proposal.</Unavailable>;
    }

    const amount = new Intl.NumberFormat("en-IN", { style: "currency", currency: from.currency })
      .format(parsed.data.amountMinor / 100);
    const approve = approveMcpTransferAction.bind(null, proposal.id, mcpSession.id, proposal.payload as Parameters<typeof approveMcpTransferAction>[2]);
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

  // ── Generic MCP proposal (every other confirmable command type) ───────────
  return (
    <main className="mx-auto max-w-xl space-y-4 p-4">
      <Link href="/settings/mcp" className="text-sm text-muted-foreground">Back to MCP settings</Link>
      {stale ? (
        <ConsequentialActionPreview
          preview={preview}
          state={staleState}
          expiresAt={new Date(proposal.expires_at)}
          errorMessage={undefined}
        />
      ) : (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">
            {mcpSession?.client_name
              ? `Review this proposal from ${mcpSession.client_name}. Confirming records it in Spenmate; nothing happens in your assistant.`
              : "Review this proposal from your MCP assistant. Confirming records it in Spenmate; nothing happens in your assistant."}
          </p>
          {details.length > 0 && (
            <Card>
              <CardHeader><CardTitle className="text-base">Everything this will save</CardTitle></CardHeader>
              <CardContent>
                <dl className="space-y-2 text-sm" data-testid="mcp-payload-details">
                  {details.map((detail, index) => (
                    <div key={`${detail.label}-${index}`}>
                      <dt className="font-medium">{detail.label}</dt>
                      <dd className="break-words text-muted-foreground">{detail.value}</dd>
                    </div>
                  ))}
                </dl>
              </CardContent>
            </Card>
          )}
          <McpProposalApprovalCard confirmationId={proposal.id} preview={preview} expiresAt={proposal.expires_at} />
        </div>
      )}
    </main>
  );
}
