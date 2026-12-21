import { Skeleton } from "@/components/ui/skeleton";

/** The trial balance: the header, the pickers, then the accounts. */
export default function TrialBalanceLoading() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-[72px] w-full rounded-lg" />
      <Skeleton className="h-24 w-full rounded-xl" />
      <Skeleton className="h-96 w-full rounded-xl" />
    </div>
  );
}
