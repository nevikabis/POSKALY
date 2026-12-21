import { Skeleton } from "@/components/ui/skeleton";

/** The ledger: the header, the pickers, then the lines. */
export default function LedgerLoading() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-[72px] w-full rounded-lg" />
      <Skeleton className="h-24 w-full rounded-xl" />
      <Skeleton className="h-80 w-full rounded-xl" />
    </div>
  );
}
