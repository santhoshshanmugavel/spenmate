"use client";

import { ErrorState } from "@/components/spencare/error-state";

/**
 * Route-level error boundary for Gmail Review.
 *
 * Next.js 16.3+ passes `error`, `reset` and `retry` (`retry` is stable from 16.3.0;
 * 16.2 exposed it as `unstable_retry`); `retry` re-fetches and
 * re-renders the segment. The error value is intentionally not rendered —
 * server errors could expose internal details. Retrying only reloads the
 * Review page; it never re-submits a financial action.
 */
export default function GmailReviewError({
  retry,
}: {
  error: unknown;
  reset: () => void;
  retry: () => void;
}) {
  return (
    <div className="mx-auto flex min-h-[50vh] max-w-2xl items-center justify-center px-4">
      <ErrorState
        title="Gmail Review didn't load"
        description="Your transactions are unchanged. Try again to reload your review list."
        onRetry={retry}
      />
    </div>
  );
}
