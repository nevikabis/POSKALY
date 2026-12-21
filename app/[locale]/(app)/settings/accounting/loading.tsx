import { Skeleton } from "@/components/ui/skeleton";

/** Settings → Accounting: the tab header, the branches' cash card, then the bank card. */
export default function Loading() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-[84px] w-full rounded-lg" />
      <Skeleton className="h-48 w-full rounded-xl" />
      <Skeleton className="h-56 w-full rounded-xl" />
    </div>
  );
}
