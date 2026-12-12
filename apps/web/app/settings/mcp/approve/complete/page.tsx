import Link from "next/link";

export default function McpTransferApprovalCompletePage() {
  return (
    <main className="mx-auto max-w-xl space-y-4 p-4">
      <h1 className="text-xl font-semibold">Return to your MCP assistant</h1>
      <p>The assistant can confirm only a valid approval. Opening this page does not move money.</p>
      <Link href="/settings/mcp" className="text-primary">Back to MCP settings</Link>
    </main>
  );
}
