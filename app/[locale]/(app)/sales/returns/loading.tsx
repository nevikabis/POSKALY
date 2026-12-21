import { AdminListSkeleton } from "@/components/common/admin-list-skeleton";

export default function Loading() {
  return <AdminListSkeleton stats={0} columns={8} tabs={0} selectable={false} headerActions={1} />;
}
