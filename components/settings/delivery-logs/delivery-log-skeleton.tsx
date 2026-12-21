import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * A delivery log while it loads: the header with its way back, then the
 * table's card — title, four tabs, the search row, rows, the pager.
 */
export function DeliveryLogSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true">
      <div className="space-y-3 rounded-lg border border-border px-6 py-5">
        <Skeleton className="h-5 w-48" />
        <Skeleton className="h-4 w-full max-w-xl" />
        <Skeleton className="h-4 w-28" />
      </div>
      <Card className="gap-0 rounded-[12px] p-3 shadow-none sm:p-6">
        <Skeleton className="mb-4 h-6 w-32" />
        <div className="overflow-hidden rounded-[12px] border">
          <div className="flex gap-4 border-b px-4 py-3">
            {Array.from({ length: 4 }, (_, index) => (
              <Skeleton key={index} className="h-5 w-14" />
            ))}
          </div>
          <div className="flex flex-col gap-2 border-b px-4 py-4 lg:flex-row">
            <Skeleton className="h-10 w-full lg:max-w-[618px]" />
            <Skeleton className="h-9 w-24 lg:ms-auto" />
          </div>
          {Array.from({ length: 8 }, (_, index) => (
            <div key={index} className="flex items-center gap-4 border-b px-4 py-4 last:border-b-0">
              <div className="min-w-0 flex-1 space-y-2">
                <Skeleton className="h-4 w-40 max-w-full" />
                <Skeleton className="h-3 w-64 max-w-full" />
              </div>
              <Skeleton className="hidden h-4 w-20 md:block" />
              <Skeleton className="hidden h-6 w-16 sm:block" />
              <Skeleton className="hidden h-4 w-24 lg:block" />
              <Skeleton className="size-8 shrink-0" />
            </div>
          ))}
        </div>
        <div className="mt-4 flex items-center justify-between">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-8 w-40" />
        </div>
      </Card>
    </div>
  );
}
