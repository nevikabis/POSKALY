import { AdminListSkeleton } from "@/components/common/admin-list-skeleton";

/** The gift cards list while it loads: five tabs, the number column and five more, row actions. */
export default function Loading() {
  return <AdminListSkeleton stats={0} columns={6} tabs={5} selectable={false} headerActions={1} />;
}
