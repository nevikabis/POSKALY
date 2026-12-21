import { Skeleton } from "@/components/ui/skeleton";

/** Settings → Marketing: the tab header, the reminder, the limits, the opt-out lines, history, coupons. */
export default function Loading() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-[84px] w-full rounded-lg" />
      <Skeleton className="h-24 w-full rounded-lg" />
      <Skeleton className="h-64 w-full rounded-xl" />
      <Skeleton className="h-48 w-full rounded-xl" />
      <Skeleton className="h-40 w-full rounded-xl" />
    </div>
  );
}
