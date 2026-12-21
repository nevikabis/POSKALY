import { Skeleton } from "@/components/ui/skeleton";

/** A new receipt: the sticky header, the payment card, then the sales it pays. */
export default function NewCustomerReceiptLoading() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-[72px] w-full rounded-lg" />
      <Skeleton className="h-72 w-full rounded-xl" />
      <Skeleton className="h-48 w-full rounded-xl" />
    </div>
  );
}
