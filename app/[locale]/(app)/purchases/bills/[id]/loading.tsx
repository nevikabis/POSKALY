import { DetailFormSkeleton } from "@/components/common/detail-form-skeleton";

/** One bill: details, lines, payments and credits. */
export default function Loading() {
  return <DetailFormSkeleton cards={4} />;
}
