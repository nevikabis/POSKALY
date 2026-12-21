import { Skeleton } from "@/components/ui/skeleton";

/** CG-TB (D-464): the tables board while it loads: the head, the figures and the floor's cards. */
export default function Loading() {
  return (
    <div className="space-y-6 [&_[data-slot=skeleton]]:animate-none" aria-busy="true">
      <div className="space-y-2">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>
      <Skeleton className="h-14 w-full" />
      <Skeleton className="h-96 w-full" />
    </div>
  );
}
