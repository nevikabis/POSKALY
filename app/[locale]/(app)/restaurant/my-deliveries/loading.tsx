import { Skeleton } from "@/components/ui/skeleton";

/** rst-t4: the page while it loads: the head and the cards. */
export default function Loading() {
  return (
    <div className="space-y-6 [&_[data-slot=skeleton]]:animate-none" aria-busy="true">
      <div className="space-y-2">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>
      <Skeleton className="h-96 w-full" />
    </div>
  );
}
