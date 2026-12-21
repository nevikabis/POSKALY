import { Skeleton } from "@/components/ui/skeleton";
import { PageHeaderSkeleton } from "@/components/common/page-header";

/** The reports hub: a title and a grid of report cards. */
export default function ReportsLoading() {
  return (
    <div className="space-y-6">
      <PageHeaderSkeleton actions={0} />
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 12 }, (_, index) => (
          <Skeleton key={index} className="h-[92px] w-full rounded-card" />
        ))}
      </div>
    </div>
  );
}
