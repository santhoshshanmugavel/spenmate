import { Skeleton } from "@/components/ui/skeleton";

export default function CardDetailLoading() {
  return (
    <div className="mx-auto max-w-3xl py-8 px-4 md:px-6 space-y-6">
      {/* Back link */}
      <Skeleton className="h-4 w-24" />
      {/* Card header */}
      <div className="space-y-2">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-4 w-32" />
      </div>
      {/* Statement summary */}
      <Skeleton className="h-36 rounded-xl" />
      {/* Tabs */}
      <Skeleton className="h-9 w-full rounded-lg" />
      {/* Content */}
      <Skeleton className="h-48 rounded-xl" />
    </div>
  );
}
