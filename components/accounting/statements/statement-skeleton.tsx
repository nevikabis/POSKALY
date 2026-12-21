import { Skeleton } from "@/components/ui/skeleton";

/** A statement loading: the header, the pickers, the figures, the table. */
export function StatementSkeleton({ cards = 0 }: { cards?: number }) {
  return (
    <div className="space-y-4">
      <Skeleton className="h-[72px] w-full rounded-lg" />
      <Skeleton className="h-24 w-full rounded-xl" />
      {cards ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: cards }, (_, index) => (
            <Skeleton key={index} className="h-24 w-full rounded-xl" />
          ))}
        </div>
      ) : null}
      <Skeleton className="h-96 w-full rounded-xl" />
    </div>
  );
}
