import { Skeleton } from "@/components/ui/skeleton";

export default function SettingsLoading() {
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
      <main className="flex flex-1 overflow-hidden">
        <div className="hidden md:flex w-52 border-r flex-col py-6 px-3 gap-2 shrink-0">
          {[0, 1, 2, 3, 4, 5, 6].map((i) => (
            <Skeleton key={i} className="h-8 w-full rounded-lg" />
          ))}
        </div>
        <div className="flex-1 overflow-y-auto px-6 py-8 space-y-6">
          <Skeleton className="h-7 w-40 rounded-lg" />
          <Skeleton className="h-32 rounded-2xl" />
          <Skeleton className="h-24 rounded-2xl" />
          <Skeleton className="h-24 rounded-2xl" />
          <Skeleton className="h-24 rounded-2xl" />
        </div>
      </main>
    </div>
  );
}
