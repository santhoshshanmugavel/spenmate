"use client";

import { AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * Persistent, customer-facing error for a failed Review action.
 *
 * Rendered inline (not toast-only) so the customer keeps the form context
 * and has an explicit, safe retry path. Never pass raw server/database
 * messages here — callers pass curated copy.
 *
 * The message uses the foreground token, not `text-destructive`: measured in
 * real Chrome, destructive text on its own 5% tint is 4.42:1 in light mode
 * (WCAG AA needs 4.5:1 for 12px text). The destructive border, tint and icon
 * still carry the error semantics.
 */
export function ReviewActionError({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex w-full items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-xs text-foreground"
    >
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
      <div className="flex-1 space-y-1.5">
        <p>{message}</p>
        {onRetry ? (
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>
            Try again
          </Button>
        ) : null}
      </div>
    </div>
  );
}
