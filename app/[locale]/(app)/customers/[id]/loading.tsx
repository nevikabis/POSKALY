import { Skeleton } from "@/components/ui/skeleton";
import { DetailFormSkeleton } from "@/components/common/detail-form-skeleton";

/** The customer header with its four figures, then the profile cards. */
export default function Loading() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-36 w-full rounded-xl" />
      <DetailFormSkeleton cards={4} />
    </div>
  );
}
