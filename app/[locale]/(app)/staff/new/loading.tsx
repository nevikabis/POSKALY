import { DetailFormSkeleton } from "@/components/common/detail-form-skeleton";

/** Three cards: the person, where they work, how they sign in. */
export default function Loading() {
  return <DetailFormSkeleton cards={3} className="mx-auto max-w-3xl lg:grid-cols-1" />;
}
