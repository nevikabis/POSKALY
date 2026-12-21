import { AdminListSkeleton } from "@/components/common/admin-list-skeleton";

export default function InventoryLoading() {
  return <AdminListSkeleton stats={0} columns={5} rows={10} tabs={4} />;
}
