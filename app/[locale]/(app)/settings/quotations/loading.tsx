import { Skeleton } from "@/components/ui/skeleton";

/** Settings → Quotations: the tab header, the switch, the new quotations' card. */
export default function Loading() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-[84px] w-full rounded-lg" />
      <Skeleton className="h-20 w-full rounded-xl" />
      <Skeleton className="h-72 w-full rounded-xl" />
    </div>
  );
}
