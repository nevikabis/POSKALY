import { DetailFormSkeleton } from "@/components/common/detail-form-skeleton";

/** A new bill: the bill, goods received, charges. */
export default function Loading() {
  return <DetailFormSkeleton cards={3} />;
}
