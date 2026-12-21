import { DetailFormSkeleton } from "@/components/common/detail-form-skeleton";

/** One goods receipt: details, products, bills and returns. */
export default function Loading() {
  return <DetailFormSkeleton cards={3} />;
}
