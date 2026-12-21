import { Skeleton } from "@/components/ui/skeleton";

/** One receipt: the header, the details card, then the sales it paid. */
export default function CustomerReceiptLoading() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-[72px] w-full rounded-lg" />
      <Skeleton className="h-44 w-full rounded-xl" />
      <Skeleton className="h-48 w-full rounded-xl" />
    </div>
  );
}
