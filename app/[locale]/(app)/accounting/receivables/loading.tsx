import { Skeleton } from "@/components/ui/skeleton";

/** Receivables: the header, the filters, the totals, then the customers. */
export default function ReceivablesLoading() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-[72px] w-full rounded-lg" />
      <Skeleton className="h-24 w-full rounded-xl" />
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {Array.from({ length: 6 }).map((_, index) => (
          <Skeleton key={index} className="h-16 rounded-lg" />
        ))}
      </div>
      <Skeleton className="h-96 w-full rounded-xl" />
    </div>
  );
}
