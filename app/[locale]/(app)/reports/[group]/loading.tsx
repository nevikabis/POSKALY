import { Skeleton } from "@/components/ui/skeleton";

/** A report loading: the group's title and tabs, the toolbar, the table. */
export default function ReportLoading() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-12 w-full max-w-xs rounded-lg" />
      <div className="flex gap-2 overflow-hidden">
        {Array.from({ length: 5 }, (_, index) => (
          <Skeleton key={index} className="h-8 w-32 shrink-0 rounded-md" />
        ))}
      </div>
      <Skeleton className="h-28 w-full rounded-xl" />
      <Skeleton className="h-96 w-full rounded-xl" />
    </div>
  );
}
