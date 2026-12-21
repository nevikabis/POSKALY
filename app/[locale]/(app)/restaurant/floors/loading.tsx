import { Skeleton } from "@/components/ui/skeleton";

/** RST5 (D-330): the floor plan while it loads: the head, the floors' tabs and the grid. */
export default function Loading() {
  return (
    <div className="space-y-6 [&_[data-slot=skeleton]]:animate-none" aria-busy="true">
      <div className="space-y-2">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-96 w-full" />
    </div>
  );
}
