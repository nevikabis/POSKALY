import { AdminListSkeleton } from "@/components/common/admin-list-skeleton";

/** Payables: the header, the four totals, then the suppliers. */
export default function PayablesLoading() {
  return (
    <AdminListSkeleton
      stats={4}
      columns={6}
      rows={8}
      tabs={0}
      selectable={false}
      rowActions={false}
      thumbnail={false}
      headerActions={0}
      toolbarAction={false}
    />
  );
}
