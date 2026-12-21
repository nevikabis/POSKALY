import { Skeleton } from "@/components/ui/skeleton";

/** Settings → Loyalty: the tab header, the switch, earning and spending, then the tiers. */
export default function Loading() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-[84px] w-full rounded-lg" />
      <Skeleton className="h-24 w-full rounded-xl" />
      <Skeleton className="h-96 w-full rounded-xl" />
      <Skeleton className="h-64 w-full rounded-xl" />
    </div>
  );
}
