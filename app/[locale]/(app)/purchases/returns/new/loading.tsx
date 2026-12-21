import { DetailFormSkeleton } from "@/components/common/detail-form-skeleton";

/** A new return: the receipt, then what goes back. */
export default function Loading() {
  return <DetailFormSkeleton cards={2} />;
}
