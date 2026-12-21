import { Skeleton } from "@/components/ui/skeleton";

/** CG-08 (D-460): Menu availability while it loads: the head and the sold-out card. */
export default function Loading() {
  return (
    <div className="mx-auto w-full max-w-[760px] space-y-6 [&_[data-slot=skeleton]]:animate-none" aria-busy="true">
      <div className="space-y-2">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>
      <Skeleton className="h-64 w-full" />
    </div>
  );
}
