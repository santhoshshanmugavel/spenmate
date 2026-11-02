import { Skeleton } from "@/components/ui/skeleton";

export default function VehicleDetailLoading() {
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
      <main className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-5xl py-8 px-4 space-y-4">
          <Skeleton className="h-40 w-full rounded-2xl" />
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <Skeleton key={i} className="h-20 rounded-xl" />
            ))}
          </div>
          <Skeleton className="h-32 rounded-2xl" />
        </div>
      </main>
    </div>
  );
}
