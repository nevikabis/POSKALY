import { Skeleton } from "@/components/ui/skeleton";

/** Owner's money and loans: the header, the tabs and totals, the list. */
export default function OwnerLoansLoading() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-[72px] w-full rounded-lg" />
      <Skeleton className="h-24 w-full rounded-xl" />
      <Skeleton className="h-80 w-full rounded-xl" />
    </div>
  );
}
