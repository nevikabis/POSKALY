import { AdminListSkeleton } from "@/components/common/admin-list-skeleton";

/**
 * The Activity Log's shape while it loads: a title, the search row with its
 * filters, seven columns (time, who, action, record, what happened, IP,
 * outcome), no tabs, no checkbox, no row actions. The route's `loading.tsx` and
 * the list's own Suspense fallback draw the same frame.
 */
export function ActivityLogListSkeleton() {
  return (
    <AdminListSkeleton
      stats={0}
      columns={7}
      rows={10}
      tabs={0}
      selectable={false}
      rowActions={false}
      thumbnail={false}
      headerActions={0}
      toolbarAction={false}
    />
  );
}
