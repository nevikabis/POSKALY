import { Skeleton } from "@/components/ui/skeleton";

/** Fiscal periods: the header, the close card, then the history. */
export default function PeriodsLoading() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-[72px] w-full rounded-lg" />
      <Skeleton className="h-36 w-full rounded-xl" />
      <Skeleton className="h-64 w-full rounded-xl" />
    </div>
  );
}
