import { Skeleton } from "@/components/ui/skeleton";

/** RST7 (D-337): the kitchen display while it loads: the head, the stations and the three columns. */
export default function Loading() {
  return (
    <div className="space-y-4 [&_[data-slot=skeleton]]:animate-none" aria-busy="true">
      <div className="space-y-2">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>
      <Skeleton className="h-10 w-full" />
      <div className="grid gap-4 lg:grid-cols-3">
        <Skeleton className="h-96 w-full" />
        <Skeleton className="h-96 w-full" />
        <Skeleton className="h-96 w-full" />
      </div>
    </div>
  );
}
