import { DetailFormSkeleton } from "@/components/common/detail-form-skeleton";

/** One purchase order: details, products, receipts and history. */
export default function Loading() {
  return <DetailFormSkeleton cards={4} />;
}
