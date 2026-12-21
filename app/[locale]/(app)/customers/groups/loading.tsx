import { AdminListSkeleton } from "@/components/common/admin-list-skeleton";

/** The groups list: a name and a count per row. */
export default function Loading() {
  return <AdminListSkeleton stats={0} columns={2} tabs={0} selectable={false} headerActions={1} />;
}
