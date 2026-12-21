import { Skeleton } from "@/components/ui/skeleton";

/** One journal: the header, the details card, then the lines. */
export default function JournalLoading() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-[72px] w-full rounded-lg" />
      <Skeleton className="h-40 w-full rounded-xl" />
      <Skeleton className="h-56 w-full rounded-xl" />
    </div>
  );
}
