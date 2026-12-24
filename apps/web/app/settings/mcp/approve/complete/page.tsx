import Link from "next/link";

export default function McpTransferApprovalCompletePage() {
  return (
    <main className="mx-auto max-w-xl space-y-4 p-4">
      <h1 className="text-xl font-semibold">Transfer approved and recorded</h1>
      <p>The approved transfer has been recorded in Spenmate. You can close this page.</p>
      <Link href="/settings/mcp" className="text-primary">Back to MCP settings</Link>
    </main>
  );
}
