import { Skeleton } from "@/components/ui/skeleton";
import { PageHeaderSkeleton } from "@/components/common/page-header";

/** The statements: a title and a card for each. */
export default function StatementsLoading() {
  return (
    <div className="space-y-4">
      <PageHeaderSkeleton actions={0} />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: 6 }, (_, index) => (
          <Skeleton key={index} className="h-[92px] w-full rounded-card" />
        ))}
      </div>
    </div>
  );
}
