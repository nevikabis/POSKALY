import { DetailFormSkeleton } from "@/components/common/detail-form-skeleton";

/** One transfer: details, items and history. */
export default function Loading() {
  return <DetailFormSkeleton cards={3} />;
}
