import { AdminListSkeleton } from "@/components/common/admin-list-skeleton";

export default function MovementsLoading() {
  return <AdminListSkeleton stats={0} columns={7} rows={10} tabs={0} toolbarAction={false} />;
}
