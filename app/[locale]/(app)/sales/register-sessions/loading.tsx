import { AdminListSkeleton } from "@/components/common/admin-list-skeleton";

export default function Loading() {
  return <AdminListSkeleton stats={0} columns={7} tabs={3} selectable={false} headerActions={1} />;
}
