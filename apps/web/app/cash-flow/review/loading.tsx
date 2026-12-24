import { Skeleton } from "@/components/ui/skeleton";

export default function ReviewLoading() {
  return (
    <div className="mx-auto max-w-2xl space-y-3 py-6 px-4">
      <span className="sr-only" role="status" aria-live="polite">
        Loading your Gmail review…
      </span>
      {Array.from({ length: 5 }).map((_, i) => (
        <Skeleton key={i} className="h-24 w-full rounded-lg" aria-hidden="true" />
      ))}
    </div>
  );
}
