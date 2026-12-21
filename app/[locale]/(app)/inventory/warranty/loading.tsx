import { AdminListSkeleton } from "@/components/common/admin-list-skeleton";

/** Inventory → Warranty claims while it loads. */
export default function Loading() {
  return <AdminListSkeleton stats={0} columns={6} rows={8} tabs={3} />;
}
