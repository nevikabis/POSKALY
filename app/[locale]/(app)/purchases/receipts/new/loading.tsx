import { DetailFormSkeleton } from "@/components/common/detail-form-skeleton";

/** Goods without an order: the receipt, then its products. */
export default function Loading() {
  return <DetailFormSkeleton cards={2} />;
}
