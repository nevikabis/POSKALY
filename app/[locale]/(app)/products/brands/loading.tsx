import { AdminListSkeleton } from "@/components/common/admin-list-skeleton";

// Counts mirror brands/page.tsx and
// components/catalog/brands-data-table.tsx (3 tabs, 3 data columns, no
// import/export pill).
export default function BrandsLoading() {
  return <AdminListSkeleton stats={0} columns={3} tabs={3} toolbarAction={false} />;
}
