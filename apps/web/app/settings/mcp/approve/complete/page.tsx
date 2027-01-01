import Link from "next/link";
import { Card, CardContent } from "@/components/ui/card";

export default function ApprovedCompletePage() {
  return (
    <main className="mx-auto max-w-xl space-y-4 p-4">
      <Card>
        <CardContent className="p-6 text-sm">
          <h1 className="text-xl font-semibold">Your request was approved and recorded</h1>
          <p className="mt-2 text-muted-foreground">
            The approved action has been recorded in Spenmate. You can close this
            page and return to your assistant conversation.
          </p>
          <Link href="/settings/mcp" className="mt-4 inline-block text-sm text-muted-foreground">
            Back to MCP settings
          </Link>
        </CardContent>
      </Card>
    </main>
  );
}
