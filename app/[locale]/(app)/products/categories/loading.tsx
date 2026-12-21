import { AdminListSkeleton } from "@/components/common/admin-list-skeleton";

// Counts mirror categories/page.tsx and
// components/catalog/categories-data-table.tsx (3 tabs, 4 data columns, no
// import/export pill).
export default function CategoriesLoading() {
  return <AdminListSkeleton stats={0} columns={4} tabs={3} toolbarAction={false} />;
}
