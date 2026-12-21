import { DetailFormSkeleton } from "@/components/common/detail-form-skeleton";

/** The member page's cards, two by two. */
export default function Loading() {
  return <DetailFormSkeleton cards={4} className="mx-auto max-w-4xl" />;
}
