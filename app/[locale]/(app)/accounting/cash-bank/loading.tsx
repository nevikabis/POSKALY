import { AdminListSkeleton } from "@/components/common/admin-list-skeleton";

/** Cash and bank: the header and its actions, then the accounts. */
export default function CashBankLoading() {
  return (
    <AdminListSkeleton
      stats={0}
      columns={3}
      rows={6}
      tabs={0}
      selectable={false}
      rowActions={false}
      thumbnail={false}
      headerActions={2}
      toolbarAction={false}
    />
  );
}
