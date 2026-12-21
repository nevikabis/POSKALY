import { AdminListSkeleton } from "@/components/common/admin-list-skeleton";

export default function CountsLoading() {
  return <AdminListSkeleton stats={0} columns={6} rows={8} tabs={5} />;
}
