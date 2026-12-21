import { Skeleton } from "@/components/ui/skeleton";

/** Bank reconciliation: the header, the account, the statement, the lines. */
export default function BankReconciliationLoading() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-[72px] w-full rounded-lg" />
      <Skeleton className="h-24 w-full rounded-xl" />
      <Skeleton className="h-40 w-full rounded-xl" />
      <Skeleton className="h-80 w-full rounded-xl" />
    </div>
  );
}
