import { AdminListSkeleton } from "@/components/common/admin-list-skeleton";

export default function LowStockLoading() {
  return <AdminListSkeleton stats={0} columns={5} rows={8} tabs={0} toolbarAction={false} />;
}
