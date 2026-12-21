import { AdminListSkeleton } from "@/components/common/admin-list-skeleton";

/** Purchasing → Goods received: the table while it loads. */
export default function Loading() {
  return <AdminListSkeleton stats={0} columns={5} rows={8} tabs={4} />;
}
