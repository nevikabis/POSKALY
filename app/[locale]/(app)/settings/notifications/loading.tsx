import { Skeleton } from "@/components/ui/skeleton";

/** Settings → Notifications: the tab header, the team's events, the customers' notices, then the timing card. */
export default function Loading() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-[84px] w-full rounded-lg" />
      <Skeleton className="h-[540px] w-full rounded-xl" />
      <Skeleton className="h-44 w-full rounded-xl" />
      <Skeleton className="h-72 w-full rounded-xl" />
    </div>
  );
}
