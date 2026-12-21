import { Skeleton } from "@/components/ui/skeleton";

/** Chart of accounts: the header, then one card per account type. */
export default function AccountsLoading() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-[84px] w-full rounded-lg" />
      {Array.from({ length: 5 }, (_, index) => (
        <Skeleton key={index} className="h-48 w-full rounded-xl" />
      ))}
    </div>
  );
}
