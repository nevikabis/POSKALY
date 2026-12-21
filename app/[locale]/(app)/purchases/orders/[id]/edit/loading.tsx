import { DetailFormSkeleton } from "@/components/common/detail-form-skeleton";

/** Editing a draft order: the order, then its products. */
export default function Loading() {
  return <DetailFormSkeleton cards={2} />;
}
