import { DetailFormSkeleton } from "@/components/common/detail-form-skeleton";

/** One gift card: its facts and its history. */
export default function Loading() {
  return <DetailFormSkeleton cards={2} />;
}
