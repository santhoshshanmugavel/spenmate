import { Skeleton } from "@/components/ui/skeleton";

export default function SpensaConversationLoading() {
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
      <main className="flex-1 flex flex-col overflow-hidden">
        <div className="flex-1 overflow-y-auto px-4 py-6 space-y-4">
          {[0, 1, 2].map((i) => (
            <div key={i} className={`flex gap-3 ${i % 2 === 0 ? "justify-end" : ""}`}>
              <Skeleton className={`h-12 rounded-2xl ${i % 2 === 0 ? "w-3/4" : "w-2/3"}`} />
            </div>
          ))}
        </div>
        <div className="border-t p-4">
          <Skeleton className="h-12 w-full rounded-2xl" />
        </div>
      </main>
    </div>
  );
}
