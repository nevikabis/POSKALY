import { DetailFormSkeleton } from "@/components/common/detail-form-skeleton";

/** The new-supplier form: details, terms, address, a first note. */
export default function Loading() {
  return <DetailFormSkeleton cards={4} />;
}
