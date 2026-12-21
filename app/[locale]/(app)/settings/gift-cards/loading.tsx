import { Skeleton } from "@/components/ui/skeleton";

/** Settings → Gift cards: the tab header, the switch, the code format, then amounts and expiry. */
export default function Loading() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-[84px] w-full rounded-lg" />
      <Skeleton className="h-24 w-full rounded-xl" />
      <Skeleton className="h-80 w-full rounded-xl" />
      <Skeleton className="h-72 w-full rounded-xl" />
    </div>
  );
}
