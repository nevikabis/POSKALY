import { AdminListSkeleton } from "@/components/common/admin-list-skeleton";

/** The customer list while it loads: five tabs, a customer column and four more, row actions. */
export default function Loading() {
  return <AdminListSkeleton stats={0} columns={5} tabs={5} selectable={false} headerActions={4} />;
}
