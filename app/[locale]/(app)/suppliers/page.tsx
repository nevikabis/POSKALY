import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { SupplierListContent } from "@/components/suppliers/supplier-list-content";
import { SUPPLIER_BALANCE_PERMISSION } from "@/lib/suppliers/supplier-types";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Suppliers: who the business buys from, their terms and what is owed to them. */
export default async function SuppliersPage({ params }: PageProps) {
  const { locale } = await params;
  const session = await requirePermission(locale, "suppliers.view");
  const permissions = session.user.permissions;
  return (
    <SupplierListContent
      canCreate={hasPermission(permissions, "suppliers.create")}
      canEdit={hasPermission(permissions, "suppliers.edit")}
      canDelete={hasPermission(permissions, "suppliers.delete")}
      canExport={hasPermission(permissions, "suppliers.import")}
      canSeeBalance={hasPermission(permissions, SUPPLIER_BALANCE_PERMISSION)}
    />
  );
}
