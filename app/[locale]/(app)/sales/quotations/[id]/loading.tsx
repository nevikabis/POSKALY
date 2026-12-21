import { DetailFormSkeleton } from "@/components/common/detail-form-skeleton";

/** One quotation: details, lines, notes and history. */
export default function Loading() {
  return <DetailFormSkeleton cards={4} />;
}
