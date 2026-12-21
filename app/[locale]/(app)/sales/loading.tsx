import { AdminListSkeleton } from "@/components/common/admin-list-skeleton";

/** The sales list while it loads: six tabs, a number column and five more, row actions. */
export default function Loading() {
  return <AdminListSkeleton stats={0} columns={6} tabs={6} selectable={false} headerActions={2} />;
}
