import { AdminListSkeleton } from "@/components/common/admin-list-skeleton";

/** The staff list's shape while it loads: tabs, a person column with an avatar, three more, row actions. */
export default function Loading() {
  return <AdminListSkeleton stats={0} columns={4} tabs={4} selectable={false} headerActions={3} />;
}
