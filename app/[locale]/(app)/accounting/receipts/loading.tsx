import { AdminListSkeleton } from "@/components/common/admin-list-skeleton";

export default function CustomerReceiptsLoading() {
  return <AdminListSkeleton stats={0} columns={6} rows={10} tabs={3} selectable={false} thumbnail={false} />;
}
