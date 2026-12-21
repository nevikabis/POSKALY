import { DetailFormSkeleton } from "@/components/common/detail-form-skeleton";

/** A new payment: the payment, then the bills it pays. */
export default function Loading() {
  return <DetailFormSkeleton cards={2} />;
}
