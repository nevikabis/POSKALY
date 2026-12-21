import { Skeleton } from "@/components/ui/skeleton";

/** The notifications page: the title, the tabs and filter, then the rows. */
export default function Loading() {
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <div className="space-y-2">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>
      <div className="flex flex-col gap-3 sm:flex-row sm:justify-between">
        <Skeleton className="h-9 w-72 max-w-full rounded-full" />
        <Skeleton className="h-9 w-64 max-w-full" />
      </div>
      <div className="space-y-px overflow-hidden rounded-lg border">
        {Array.from({ length: 6 }, (_, index) => (
          <Skeleton key={index} className="h-24 w-full rounded-none" />
        ))}
      </div>
    </div>
  );
}
