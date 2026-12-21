import { AdminListSkeleton } from "@/components/common/admin-list-skeleton";

/** A warranty claim while it loads. */
export default function Loading() {
  return <AdminListSkeleton stats={0} columns={4} rows={6} tabs={0} />;
}
