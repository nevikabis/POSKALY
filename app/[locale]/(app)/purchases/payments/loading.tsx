import { AdminListSkeleton } from "@/components/common/admin-list-skeleton";

/** Purchasing → Payments: the table while it loads. */
export default function Loading() {
  return <AdminListSkeleton stats={0} columns={5} rows={8} tabs={2} />;
}
