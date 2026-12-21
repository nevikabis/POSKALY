import { Skeleton } from "@/components/ui/skeleton";
import { DetailFormSkeleton } from "@/components/common/detail-form-skeleton";

/** The supplier header, then the detail cards. */
export default function Loading() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-28 w-full rounded-xl" />
      <DetailFormSkeleton cards={3} />
    </div>
  );
}
