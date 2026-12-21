import { DetailFormSkeleton } from "@/components/common/detail-form-skeleton";

/** A new purchase order: the order, then its products. */
export default function Loading() {
  return <DetailFormSkeleton cards={2} />;
}
