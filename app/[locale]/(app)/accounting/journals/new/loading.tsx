import { Skeleton } from "@/components/ui/skeleton";

/** A new journal: the sticky header, the details card, then the lines card. */
export default function NewJournalLoading() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-[72px] w-full rounded-lg" />
      <Skeleton className="h-36 w-full rounded-xl" />
      <Skeleton className="h-72 w-full rounded-xl" />
    </div>
  );
}
