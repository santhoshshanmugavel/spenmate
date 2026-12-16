import Link from "next/link";

const ERROR_MESSAGES: Record<string, string> = {
  approval_failed: "The transfer approval could not be recorded. Reload and review it again.",
  transfer_failed: "The approved transfer could not be completed. Nothing was moved twice; check your accounts before retrying.",
  cancel_failed: "The proposal could not be cancelled. Reload and try again.",
  proposal_changed: "The proposal changed after it was displayed. Reload and review the new details before approving.",
  proposal_unavailable: "That proposal was not found, or it is no longer available to you.",
  confirmation_expired: "That proposal has expired. Ask your assistant to propose it again.",
  confirmation_not_pending: "That proposal was already approved or cancelled.",
  not_authorized: "You are not authorized to approve that proposal.",
  privacy_mode_enabled: "Turn off Privacy Mode in Spencare before approving MCP proposals.",
};

export default async function McpApprovalCompletePage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; reason?: string }>;
}) {
  const { status, reason } = await searchParams;
  const failed = status === "error";
  const message = failed
    ? ERROR_MESSAGES[reason ?? ""] ?? "Something went wrong while handling that proposal."
    : null;

  return (
    <main className="mx-auto max-w-xl space-y-4 p-4">
      {failed ? (
        <>
          <h1 className="text-xl font-semibold">Proposal not approved</h1>
          <p>{message}</p>
          <p className="text-sm text-muted-foreground">
            Nothing was applied to your accounts by this page unless the action already completed.
          </p>
        </>
      ) : (
        <>
          <h1 className="text-xl font-semibold">Approved in Spencare</h1>
          <p>Your approval was recorded. You can return to your MCP assistant.</p>
          <p className="text-sm text-muted-foreground">
            The assistant cannot approve or confirm anything itself; only this authenticated screen can.
          </p>
        </>
      )}
      <Link href="/settings/mcp" className="text-primary">Back to MCP settings</Link>
    </main>
  );
}
