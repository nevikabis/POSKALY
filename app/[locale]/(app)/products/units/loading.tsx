import { AdminListSkeleton } from "@/components/common/admin-list-skeleton";

/** Units: the catalogue table (tabs, search, five columns). */
export default function Loading() {
  return <AdminListSkeleton stats={0} columns={5} rows={5} tabs={3} selectable={false} thumbnail={false} toolbarAction={false} />;
}
