import { AdminListSkeleton } from "@/components/common/admin-list-skeleton";

export default function ExpensesLoading() {
  return <AdminListSkeleton stats={0} columns={6} rows={10} tabs={4} selectable={false} thumbnail={false} />;
}
