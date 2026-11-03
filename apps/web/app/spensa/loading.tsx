import { Skeleton } from "@/components/ui/skeleton";

export default function SpensaLoading() {
  return (
    <div className="flex h-dvh w-full overflow-hidden bg-background">
      <div className="hidden md:flex w-16 flex-col items-center border-r py-4 gap-3 px-2">
        <Skeleton className="h-7 w-7 rounded-full" />
        <div className="flex flex-col gap-3 flex-1 mt-6">
          {[0, 1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-8 w-8 rounded-lg" />
          ))}
        </div>
        <Skeleton className="h-8 w-8 rounded-full" />
      </div>
      <main className="flex flex-col flex-1 overflow-hidden">
        <div className="flex-1 overflow-y-auto px-4 py-6 space-y-4 max-w-2xl mx-auto w-full">
          <div className="flex gap-3">
            <Skeleton className="h-8 w-8 rounded-full shrink-0" />
            <Skeleton className="h-20 flex-1 rounded-2xl" />
          </div>
          <div className="flex gap-3 flex-row-reverse">
            <Skeleton className="h-10 w-48 rounded-2xl" />
          </div>
          <div className="flex gap-3">
            <Skeleton className="h-8 w-8 rounded-full shrink-0" />
            <Skeleton className="h-32 flex-1 rounded-2xl" />
          </div>
        </div>
        <div className="border-t px-4 py-3 max-w-2xl mx-auto w-full">
          <Skeleton className="h-12 w-full rounded-xl" />
        </div>
      </main>
    </div>
  );
}
