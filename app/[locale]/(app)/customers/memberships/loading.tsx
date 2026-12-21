import { AdminListSkeleton } from "@/components/common/admin-list-skeleton";

/** Customers → Memberships and packages: the page while it loads. */
export default function Loading() {
  return <AdminListSkeleton stats={0} columns={7} rows={8} tabs={3} />;
}
