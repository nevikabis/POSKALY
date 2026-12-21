import { AdminListSkeleton } from "@/components/common/admin-list-skeleton";

/** The supplier list while it loads: four tabs, three columns, row actions. */
export default function Loading() {
  return <AdminListSkeleton stats={0} columns={3} tabs={4} selectable={false} headerActions={2} />;
}
