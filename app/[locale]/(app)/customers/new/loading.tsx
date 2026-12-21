import { DetailFormSkeleton } from "@/components/common/detail-form-skeleton";

/** The new-customer form: contact, group and tags, address, credit, a first note. */
export default function Loading() {
  return <DetailFormSkeleton cards={4} />;
}
